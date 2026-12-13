import type { PositionProblem, ReadPosition } from "./position";
import {
  leadStart,
  NEXT_MARK,
  nextItemWords,
  radiusMetres,
  radiusWordings,
  type RadiusWording
} from "./radius";

/**
 * A list number or letter: `2.`, `3)`, `(4)`, `B.`; a letter also before a colon or a hyphen
 * (`A:`, Kystverket NAVAREA XIX 144/26; `A-`, `A -`, SHN NAVAREA VI 0425/26 and P-0014/26) or
 * alone on its line (IHM NAVAREA III 0092/22 and 0169/26).
 */
const MARKER =
  /\(?(?:\d{1,2}|\b[A-Z])[.)]|\b[A-Z](?::|[ \t]?-(?![A-Z]))|(?<=\n[ \t]*)[A-Z](?=[ \t]*\r?\n)/g;
/** A position word right before a list's first position, after its marker: `1. PSN a`, `1. POSN: a`. */
const LEADING_WORD = /(?:^|[^\w])(?:PSN|POSN?|POSITIONS?)[.:]?$/;
/** A marker that ends where the white space before a list's first position starts. */
const LEADING_MARKER = /(?:^|[\s:,;]|(?<!\d)\/)(?:\(?(?:\d{1,2}|[A-Z])[.)]|[A-Z](?::|[ \t]?-))$/;

/** Whether the letter at `at` stands alone on its line, maybe with spaces or tabs around it. */
export function aloneOnLine(text: string, at: number): boolean {
  let before = at;
  while (before > 0 && /[ \t]/.test(text.charAt(before - 1))) {
    before -= 1;
  }
  return (
    /^[A-Z]$/.test(text.charAt(at)) &&
    (before === 0 || text.charAt(before - 1) === "\n") &&
    /^[ \t]*\r?\n/.test(text.slice(at + 1, at + 20))
  );
}

/** The index before the white space that ends at `at`. */
function beforeSpace(text: string, at: number): number {
  let end = at;
  while (end > 0 && /\s/.test(text.charAt(end - 1))) {
    end -= 1;
  }
  return end;
}

/**
 * A marker that starts a word: at the start, or after white space, `:`, `,`, `;`, or `/` that
 * no digit stands before (`a /B. b`; `12/3.` is a date). A stop before a digit is a decimal
 * point, not a marker's (`51.5 NM`).
 */
const WORD_MARKER =
  /(?:^|[\s:,;]|(?<!\d)\/)(\(?(?:\d{1,2}|[A-Z])(?:\.(?!\d)|\))|[A-Z](?::|[ \t]?-(?![A-Z])))|(?<=(?:^|\n)[ \t]*)([A-Z])(?=[ \t]*\r?\n)/dg;

/**
 * Where the last list number or letter that starts a word in `text` from `from` to `to` stands.
 * The unit of a radius the grammar reads is none: `M)` of `(RADIUS OF 900 M)`, `M.` of
 * `WITHIN 900 M.`.
 */
export function lastMarker(text: string, from: number, to: number): number | undefined {
  // The amounts in text order, walked once with the markers, which come in text order too.
  const units = radiusWordings(text, from, to).sort((a, b) => a.amountStart - b.amountStart);
  let next = 0;
  let unitEnd = -1;
  let found: number | undefined;
  for (const m of text.slice(from, to).matchAll(WORD_MARKER)) {
    const at = from + (m.indices?.[1]?.[0] ?? m.indices?.[2]?.[0] ?? m.index);
    for (let u = units[next]; u !== undefined && u.amountStart <= at; u = units[next]) {
      unitEnd = Math.max(unitEnd, u.amountEnd);
      next += 1;
    }
    if (at >= unitEnd) {
      found = at;
    }
  }
  return found;
}

/**
 * Whether a marker stands before the position at `at`, with only white space between, of any
 * length, and maybe position words, as many as the gap between two positions takes:
 * `1. 55-09.50N 019-45.30E`, `1. PSN 55-09.50N 019-45.30E`, `B. POSITION PSN 5500N 02000E`.
 * The white space is not counted against a reach, as the gap between two positions is not.
 */
function leadingMarker(text: string, at: number): boolean {
  let end = beforeSpace(text, at);
  if (end > 0 && /\n/.test(text.slice(end, at)) && aloneOnLine(text, end - 1)) {
    return true;
  }
  for (;;) {
    const word = LEADING_WORD.exec(text.slice(Math.max(0, end - 11), end));
    if (word === null) {
      break;
    }
    end = beforeSpace(text, end - word[0].length + (/\w/.test(word[0].charAt(0)) ? 0 : 1));
  }
  return LEADING_MARKER.test(text.slice(Math.max(0, end - 5), end));
}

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
 * What may stand between two positions of one list: separators, `AND`, `TO`,
 * `PSN`, `POSITION`, and list numbers and letters such as `2.`, `3)`, `(4)` and
 * `B.`. The Polish warnings glue the number to the longitude before it
 * (`014-27.88E2.`). `AND COASTLINE` before the next list's number or letter closes one area and leads to the next (IHM NAVAREA
 * III 0092/22); extent.ts names the coast as not drawn.
 */
function joinsList(gap: string): boolean {
  const rest = gap
    .replace(
      /\bAND\s+(?:THE\s+)?COAST(?:LINE)?\b(?=\s*(?:\(?[A-Z\d]{1,2}[.):-]|[A-Z][ \t]*\r?\n))/g,
      " "
    )
    .replace(/\b(?:AND|TO|PSN|POSN?|POSITIONS?)\b/g, " ")
    .replace(MARKER, " ");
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
 * `spans` are the problems as `widened` gives them, so the caller that also
 * needs them reads the same boundaries.
 */
export function lists(
  positions: readonly ReadPosition[],
  spans: readonly Span[],
  text: string
): Run[] {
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
      if (leadingMarker(text, p.start)) {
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

/** How far after the last position a radius stated with the positions is looked for. */
const RADIUS_REACH = 60;

/**
 * Whether a radius wording that starts after the last position, at `start`, is
 * stated with it or with the next item: in its sentence, as the circle reader of
 * shape.ts looks forward, with no other number between (`c 5 NM RADIUS`, `c AREA
 * WITH RADIUS 5 NM`), or after the next item's number or letter (`c D. WITHIN 5 NM
 * OF PSN d`, `c D. AREA WITH RADIUS: 5 NM, PSN d`).
 */
function leadsToRadius(text: string, from: number, start: number): boolean {
  return nextItemWords(text.slice(from, start), false);
}

/**
 * Whether the wording `w`, after the last position at `from`, is read by a circle: with no
 * number or letter before it, by the last position's (`c 5 NM RADIUS`); after the next item's
 * number or letter, by the circle reader of that item, which starts at `window.to` and looks
 * back as shape.ts does, in its sentence and at most 120 characters. One that reader does not
 * reach is no shape's, and leaves the corners before it an area (`c D) RADIUS: 5 NM,` and 121
 * spaces before `PSN d`), and so is one after a number or letter with no position after it,
 * read or not, before the end of the text (`c D) RADIUS: 5 NM,`).
 */
function reachedFrom(text: string, window: RadiusWindow, from: number, w: RadiusWording): boolean {
  return (
    !NEXT_MARK.test(text.slice(from, w.start)) ||
    (window.to < text.length && w.start >= leadStart(text, window.to, from))
  );
}

/**
 * Whether the parts of `run`, each one position after its number or letter, are
 * the numbered corners of one list. Two or more parts must start at a number or
 * letter of their own: `A. WITHIN 9 NM OF PSN a B. b 5 NM RADIUS` has one, before
 * `b`, and its two centres keep their circles. No radius may be stated with them.
 */
function areCorners(
  run: Run,
  parts: readonly { readonly positions: readonly ReadPosition[]; readonly from: number }[],
  text: string,
  window: RadiusWindow
): boolean {
  const first = run.positions[0];
  const firstLost = first !== undefined && run.lost.some((at) => at < first.start);
  const marked = parts.filter((part) => part.from !== -Infinity).length;
  return marked > 1 && numbersCorners(parts, first, firstLost) && !statesRadius(run, text, window);
}

/** Where a radius for a list's positions may be stated: from `from`, the text before taken by no other shape, to `to`. */
export interface RadiusWindow {
  readonly from: number;
  readonly to: number;
}

/**
 * Whether a radius is stated with the run's positions: between its first and
 * its last position, for its first (`A. WITHIN 3 NM OF PSN a`), after its last
 * (`c 5 NM RADIUS`), or for the next numbered or lettered item (`c D. WITHIN 5
 * NM OF PSN d`). Numbered or lettered positions with a radius among them are
 * centres and points, each a shape of its own, not the corners of one area.
 * Only a radius a circle may have counts (`radiusMetres`): one over 50 NM is
 * read by no circle, and leaves the corners an area.
 */
function statesRadius(run: Run, text: string, window: RadiusWindow): boolean {
  const first = run.positions[0];
  const last = run.positions[run.positions.length - 1];
  if (first === undefined || last === undefined) {
    return false;
  }
  // Before the first position, any radius the circle reader of shape.ts gives it:
  // one in its sentence, at most 120 characters back and after the shape before it,
  // whatever words lead from it to the position (`WITHIN 5 NM CENTRED ON PSN a`).
  const from = leadStart(text, first.start, window.from);
  const to = Math.min(window.to, last.end + RADIUS_REACH);
  return radiusWordings(text, from, to).some(
    (w) =>
      radiusMetres(w) !== undefined &&
      (w.amountEnd <= first.start ||
        w.amountStart < last.end ||
        (leadsToRadius(text, last.end, w.start) && reachedFrom(text, window, last.end, w)))
  );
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
export function subLists(run: Run, text: string, window: RadiusWindow): ListPart[] {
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
  if (areCorners(run, parts, text, window)) {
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
