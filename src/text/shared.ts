/**
 * One radius stated for several centres (plan §5): `IN AREAS WITHIN 15 MILES OF: A. a B. b` (NGA
 * HYDROPAC 3734/26), `WITHIN 5 NM OF THE FOLLOWING POSITIONS: a, b, c`.
 */
import type { ReadPosition } from "./position";
import type { Run } from "./lists";
import { INTRODUCING, NEXT_MARK, radiusMetres, radiusWordings, type RadiusWording } from "./radius";
import type { Span } from "./words";

/** How far before the list its radius is looked for. */
const HEAD = 120;
/** How far after the list a radius of its last member is looked for. */
const TAIL = 60;
/** From the radius to the centres: `OF`, `AROUND`, `CENTRED ON`. */
const PREPOSITION = String.raw`(?:(?:RADIUS\s+)?(?:(?:OF|FROM|AROUND)\s*)?(?:CENT(?:RED|ERED)\s+(?:ON|IN|AT)\s*)?)`;
const SEVERAL = String.raw`(?:EACH(?:\s+OF)?(?:\s+THE)?(?:\s+FOLLOWING)?(?:\s+(?:POSITIONS?|PSNS?|POINTS?))?|(?:THE\s+)?(?:FOLLOWING(?:\s+(?:POSITIONS|PSNS?|POINTS|LOCATIONS))?|POSITIONS|PSNS))`;
/** Words that say several centres follow, with or without the number or letter of the first. */
const TO_SEVERAL = new RegExp(String.raw`^\s*${PREPOSITION}${SEVERAL}\s*:?\s*$`);
/** Nothing but such words, a colon or none: the number or letter after them parts the centres. */
const TO_FIRST_MARK = new RegExp(
  String.raw`^\s*${PREPOSITION}(?:${SEVERAL}|${INTRODUCING})?\s*:?\s*$`
);

export interface SharedRadius {
  readonly metres: number;
  /** Where the radius wording starts. */
  readonly start: number;
  readonly centres: readonly ReadPosition[];
}

/** Whether the list number or letter at `at` is a number; `undefined` for none there. */
function isNumber(text: string, at: number | undefined): boolean | undefined {
  const label = at === undefined ? null : /^\(?([A-Z]|\d)/.exec(text.slice(at, at + 3));
  return label === null ? undefined : /\d/.test(label[1] ?? "");
}

const MARK_ROOM = 24;
/** The number or letter of the first centre, right before it or before its position word. */
const MARK_BEFORE = new RegExp(
  String.raw`([\s:,;]|^)\(?(?:\d{1,2}|[A-Z])[.):]\s*(?:${INTRODUCING}[.:]?\s*)?$`
);

/** The number or letter that stands right before the position at `to`, no earlier than `from`. */
function firstMark(text: string, from: number, to: number): number | undefined {
  const start = Math.max(from, to - MARK_ROOM);
  const m = MARK_BEFORE.exec(text.slice(start, to));
  return m === null ? undefined : start + m.index + (m[1]?.length ?? 0);
}

/** The last radius wording from `from` to `to`. */
function lastWording(text: string, from: number, to: number): RadiusWording | undefined {
  let found: RadiusWording | undefined;
  for (const w of radiusWordings(text, from, to)) {
    if (found === undefined || w.start > found.start) {
      found = w;
    }
  }
  return found;
}

/**
 * Whether the words from the wording `w` to the list say that its radius is that of several
 * centres. A number or letter at `mark` after `OF`, `AROUND` or the like is enough when it is the
 * first of its list: a later one starts the next item, `A. a b c 9 NM AROUND B. d`.
 */
function leadsToSeveral(
  text: string,
  w: RadiusWording,
  mark: number | undefined,
  to: number
): boolean {
  const lead = text.slice(w.end, mark ?? to);
  if (mark === undefined) {
    return TO_SEVERAL.test(lead);
  }
  // `AROUND` may be the wording's own last word: `5 CABLES AROUND: A. a B. b`.
  const says = /[A-Z]/.test(lead) || /AROUND$/.test(text.slice(w.start, w.end));
  return says && TO_FIRST_MARK.test(lead) && /^\(?[A1][.):]/.test(text.slice(mark, to));
}

/**
 * Whether the numbers or letters of `run` are of one level, all numbers or all letters as the one
 * at `mark` is, and the list is whole: no further item of the level whose position stands after
 * other words, before `to`.
 */
function wholeLevel(text: string, run: Run, mark: number | undefined, to: number): boolean {
  const numbered = isNumber(text, mark);
  const last = run.positions.at(-1);
  if (last === undefined || (numbered === undefined && run.positions.length < 2)) {
    return false;
  }
  const next = to < text.length ? NEXT_MARK.exec(text.slice(last.end, to)) : null;
  return (
    run.positions.every((p, i) => i === 0 || isNumber(text, run.marks.get(p)) === numbered) &&
    (next === null || isNumber(text, last.end + next[0].search(/\(?[A-Z\d]/)) !== numbered)
  );
}

/**
 * The radius the words before `run` state for each of its positions, or `undefined`. It is shared
 * when words that name several centres lead to the list, or when the number or letter of its first
 * position stands between the radius and that position. `WITHIN 5 NM OF a AND b` may mean the water
 * between the two as well, and `A. WITHIN 5 NM OF a B. b` gives `a` its own: neither is shared.
 * Nor is a radius whose list lost a member, has numbers of two levels, goes on with an item whose
 * position stands after other words, or states another radius. `from` to `to` is the text no other
 * list took, without the words of positions not read (`owned`).
 */
export function sharedRadius(
  text: string,
  run: Run,
  bounds: { readonly from: number; readonly to: number; readonly owned: readonly Span[] }
): SharedRadius | undefined {
  const [first] = run.positions;
  const last = run.positions.at(-1);
  if (first === undefined || last === undefined || run.lost.length > 0) {
    return undefined;
  }
  const w = lastWording(text, Math.max(bounds.from, first.start - HEAD), first.start);
  const metres = w === undefined ? undefined : radiusMetres(w);
  if (w === undefined || metres === undefined) {
    return undefined;
  }
  const mark = firstMark(text, w.end, first.start);
  return leadsToSeveral(text, w, mark, first.start) &&
    wholeLevel(text, run, mark, bounds.to) &&
    !bounds.owned.some((o) => o.end > w.start && o.start < first.start) &&
    radiusWordings(text, first.end, Math.min(bounds.to, last.end + TAIL)).length === 0
    ? { metres, start: w.start, centres: run.positions }
    : undefined;
}

/**
 * Whether a radius a circle may have leads straight to the list that starts at `first`, `AREA
 * WITHIN 2 NM OF a, b AND c`: its positions are centres, also where the radius is not shared.
 */
export function centresFollow(text: string, from: number, first: number): boolean {
  const w = lastWording(text, Math.max(from, first - HEAD), first);
  return (
    w !== undefined &&
    radiusMetres(w) !== undefined &&
    TO_FIRST_MARK.test(text.slice(w.end, first)) &&
    /\b(?:OF|FROM|AROUND|CENT(?:RED|ERED))\b/.test(text.slice(w.start, first))
  );
}
