/**
 * The radius grammar (plan §5): the wordings that give one position a circle,
 * and how far before a position a radius stated for it is looked for. shape.ts
 * reads the radius from them; lists.ts asks whether a radius is stated with
 * numbered positions, through the same reader and the same reach; residue.ts
 * reads their amount and unit as an amount, so a radius it can read is never
 * unread text beside a position.
 */
import { continuesNumber, NUMBER_WORD, QUALIFIER, wordValue } from "./amount";

/**
 * A number of up to five digits, with decimals or with a space before its thousands (`2 500`),
 * or a whole number written in words.
 */
const AMOUNT = String.raw`(\d{1,2} \d{3}|\d{1,5}(?:[.,]\d{1,2})?|${NUMBER_WORD})`;
/**
 * Nautical miles also as `MN` (IHM NAVAREA III 0170/26, `10 MN`) and `MILES` (HHI 436/26,
 * `RADIUS 2 MILES`): a mile at sea is a nautical mile.
 */
const UNIT = String.raw`(NM|MN|NAUTICAL\s+MILES?|MILES?|CABLES?|CBLS?|METRES?|METERS?|M)`;

/**
 * `WITHIN 2 NM OF`, `RADIUS OF 9 NM`, `RADIUS 9 NM`, `RADIUS: 5 NM`, `WITHIN 5
 * CABLES`, `2 NM RADIUS`, `5 CABLES AROUND`, `1500 METRES RADIUS`, and a distance of a
 * position, `11 MILES OF 37-45.92N 075-19.38W`, as the members of a list under `IN AREAS
 * WITHIN:` write it (NGA NAVAREA IV 1194/26). Group 1 is the amount, group 2 the unit, and group
 * 3, `OF`, marks a distance of a position. The second pattern reads both wordings that start with
 * the amount, so the text is scanned once for them (`list-cost.test.ts`). Whether an amount is a
 * number of its own (`1  005 NM` is not) is `standsAlone`'s to say, in the whole text: a look back
 * in the pattern read a whole run of spaces from each of its spaces, in quadratic time.
 */
const WORDS_FIRST = new RegExp(
  String.raw`\b(?:WITHIN|RADIUS(?:\s+OF|:)?)\s+${QUALIFIER}${AMOUNT}\s*${UNIT}(?:\s+(?:RADIUS|AROUND))?\b`,
  "gd"
);
const AMOUNT_FIRST = new RegExp(
  String.raw`${AMOUNT}\s*${UNIT}\s+(?:(?:RADIUS|AROUND)\b|(OF))`,
  "gd"
);
/**
 * The words before an amount that make the first pattern read it, so the second does not read
 * it again (`WITHIN 2 NM OF`, `WITHIN 2 NM RADIUS`).
 */
const RADIUS_WORDS_BEFORE = new RegExp(String.raw`\b(?:WITHIN|RADIUS(?:\s+OF|:)?)\s+${QUALIFIER}$`);
/** How much of the text before an amount is read for those words. */
const WORDS_BEFORE_SPAN = 60;
/** Whether a match of `pattern` at `start` is one the first pattern reads, from words before it. */
const readByWords = (text: string, pattern: RegExp, start: number): boolean =>
  pattern === AMOUNT_FIRST &&
  RADIUS_WORDS_BEFORE.test(text.slice(Math.max(0, start - WORDS_BEFORE_SPAN), start));
/** A position after the wording, in the whole text: a search may end where the position starts. */
const POSITION_AFTER = /\s+\d/y;

/** How much of the text before a search is read with it, to see where a number there starts. */
const LOOK_BEHIND = 8;

/** One radius wording: where it stands, and where its amount and unit stand. */
export interface RadiusWording {
  readonly start: number;
  readonly end: number;
  /** From the amount to the end of the unit. */
  readonly amountStart: number;
  readonly amountEnd: number;
  readonly amount: string;
  readonly unit: string;
}

/**
 * Each radius wording that starts from `from` and ends by `to`. The few
 * characters before `from` are read too, so the end of a number cut off there
 * is not taken for a number of its own (`50000 M` of `150000 M`), and the
 * wording must end where the text's word does, not where the search does
 * (`NM` of `NMETRES`).
 */
export function radiusWordings(text: string, from = 0, to = text.length): RadiusWording[] {
  const offset = Math.max(0, from - LOOK_BEHIND);
  const searched = text.slice(offset, to);
  const found: RadiusWording[] = [];
  for (const pattern of [WORDS_FIRST, AMOUNT_FIRST]) {
    for (const m of searched.matchAll(pattern)) {
      const amount = m.indices?.[1];
      const unit = m.indices?.[2];
      const start = offset + m.index;
      const end = start + m[0].length;
      if (
        amount === undefined ||
        unit === undefined ||
        start < from ||
        readByWords(text, pattern, start) ||
        !endsWording(text, m[3] !== undefined, end) ||
        !standsAlone(text, offset + amount[0])
      ) {
        continue;
      }
      found.push({
        start,
        end,
        amountStart: offset + amount[0],
        amountEnd: offset + unit[1],
        amount: m[1] ?? "",
        unit: m[2] ?? ""
      });
    }
  }
  return found;
}

/**
 * A distance with no position after it is no radius: `110 METRES OF CABLE` measures the cable.
 * The search may end where the position starts, so the position is looked for in all the text.
 */
function endsWording(text: string, distanceOf: boolean, end: number): boolean {
  if (/\w/.test(text[end] ?? "")) {
    return false;
  }
  if (!distanceOf) {
    return true;
  }
  POSITION_AFTER.lastIndex = end;
  return POSITION_AFTER.test(text);
}

/**
 * Whether the amount at `at` is a number of its own, read in the whole text, not in
 * the search: not inside a word or a number, not signed (`-5 NM RADIUS` is no
 * radius of 5 NM), and not after another number and spaces or a tab (`1  005 NM`),
 * however far back that number stands, nor a fraction's denominator (`1/5 NM`, `denominator`),
 * nor the end of a number written in words (`ONE HUNDRED TEN MILES`, `continuesNumber`), nor three figures after a line break that may part them from their thousands
 * (`thousandsAcrossLine`).
 */
function standsAlone(text: string, at: number): boolean {
  let k = at;
  while (k > 0 && (text[k - 1] === " " || text[k - 1] === "\t")) {
    k -= 1;
  }
  const before = text[k - 1] ?? "";
  const alone = k === at ? !/[\w.,+\-\u2212\u2013]/.test(before) : !/\d/.test(before);
  return (
    alone && !denominator(text, k) && !thousandsAcrossLine(text, at) && !continuesNumber(text, at)
  );
}

/**
 * Whether the text that ends at `end`, before an amount and the spaces before it, is a figure
 * and a fraction slash, maybe with spaces or tabs around it: the amount is then the fraction's
 * denominator (`1/5 NM RADIUS`, `1 / 5 NM`, `1\u20445 NM`), not a radius of its own.
 */
function denominator(text: string, end: number): boolean {
  return /\d[ \t]*[/\u2044\u2215][ \t]*$/.test(text.slice(Math.max(0, end - 24), end));
}

/**
 * Whether the amount at `at` is three figures on the line after a number of one or two
 * figures, the line ended by any line break (`\n`, `\r`, `\r\n`, a form feed): the thousands of one amount parted by a line break (`2\n005 NM RADIUS`, `26\n500 M
 * RADIUS`) or two numbers, which cannot be told apart. A longer number before it is no
 * thousands (`2026\n500 M RADIUS`), nor is an amount of other figures (`26\n5 NM RADIUS`).
 */
function thousandsAcrossLine(text: string, at: number): boolean {
  if (!/^\d{3}(?!\d|[.,]\d)/.test(text.slice(at, at + 5))) {
    return false;
  }
  let k = at;
  let wrapped = false;
  while (k > 0 && /\s/.test(text.charAt(k - 1))) {
    wrapped ||= /[\n\r\v\f\u2028\u2029]/.test(text.charAt(k - 1));
    k -= 1;
  }
  return wrapped && /(?:^|[^\w.,])\d{1,2}$/.test(text.slice(Math.max(0, k - 3), k));
}

const NM_M = 1852;
/** A radius over this is not a circle around one position but a misreading. */
const MAX_RADIUS_M = 50 * NM_M;

/** Nautical miles (`NM`, `MN`, `MILES`), cables (a tenth of a mile) or metres. */
function unitMetres(unit: string): number {
  if (unit.startsWith("N") || unit === "MN" || unit.startsWith("MILE")) {
    return NM_M;
  }
  return unit.startsWith("C") ? NM_M / 10 : 1;
}

/**
 * The radius `w` states, in metres, or `undefined` when it is none a circle may
 * have: not over nothing, or over 50 NM. The circle reader of shape.ts and the
 * list reader of lists.ts both ask this, so a wording no circle takes does not
 * part numbered corners into centres either.
 */
export function radiusMetres(w: RadiusWording): number | undefined {
  const amount = wordValue(w.amount) ?? Number(w.amount.replace(" ", "").replace(",", "."));
  const metres = amount * unitMetres(w.unit);
  return metres > 0 && metres <= MAX_RADIUS_M ? metres : undefined;
}

/** Where the amount and unit of each radius wording in `text` stand, from the amount to the unit's end. */
export function radiusAmounts(text: string): { start: number; end: number }[] {
  return radiusWordings(text).map((w) => ({ start: w.amountStart, end: w.amountEnd }));
}

/** Where the last match of `pattern` in `text` ends, or -1. */
export function lastEnd(pattern: RegExp, text: string): number {
  let end = -1;
  for (const m of text.matchAll(pattern)) {
    end = m.index + m[0].length;
  }
  return end;
}

/** The words that introduce a position, `PSN`, `POS.`, `POSITION.`, `APPROX.`. */
export const INTRODUCING = String.raw`(?:PSN|POSN?|POSITION|APPROX)`;
/** A word that introduces a position is followed by it: its stop ends no sentence. */
const ABBREVIATED = String.raw`\b${INTRODUCING}`;
/**
 * A sentence ends at a full stop that is not a decimal point, one between two
 * digits, and does not end an abbreviation that introduces a position.
 */
export const SENTENCE_END = new RegExp(
  String.raw`(?<!\d|${ABBREVIATED})\.|(?<!${ABBREVIATED})\.(?!\d)`,
  "g"
);

/**
 * The next item's number or letter at the start of a gap: `B.`, `(B)`, `4)`, `2:`, `B-`, or a
 * letter alone on its line, after white space, `,`, `;` or a `/` no figure stands before
 * (`a /B)`), as the lists read one.
 */
export const NEXT_MARK =
  /^(?:[\s,;]|(?<!\d)\/)*(?:\(?(?:[1-9]\d?|[A-Z])[.):]|\b[A-Z][ \t]?-(?![A-Z])|(?<=\n[ \t]*)[A-Z](?=[ \t]*\r?\n))/;

/**
 * Whether `gap`, the text between a position and a radius wording, is the next item's
 * number or letter with words after it but no number and no end of a sentence, read as
 * SENTENCE_END reads one, so `APPROX.` ends none: `a (B) AREA WITH APPROX. RADIUS: 5 NM`.
 * With `marked` false the number or letter may be left out.
 */
export function nextItemWords(gap: string, marked: boolean): boolean {
  const words = gap.replace(NEXT_MARK, " ");
  return (!marked || words !== gap) && !/\d/.test(words) && words.search(SENTENCE_END) === -1;
}

/** How far before a position a radius stated for it is looked for. */
const LEAD = 120;

/** The words that lead into a radius wording: `AREA WITH`, `WITH A`, `AREA WITH APPROX.`. */
const LEAD_IN = /\b(?:AREAS?\s+)?WITH\s+(?:AN?\s+)?(?:APPROX\.?\s+)?$/;

/**
 * Where the last radius wording that ends in the reach before the position at `at`, not
 * before `from`, starts with the words that lead into it, whatever its value and wherever
 * its sentence ends: `WITHIN 51.5 NM`, `WITHIN 900 M.` and `AREA WITH RADIUS: 9 NM` are a
 * position's words though no circle takes them.
 */
export function leadingWordingStart(text: string, at: number, from: number): number | undefined {
  const reach = Math.max(from, at - LEAD);
  let start: number | undefined;
  for (const w of radiusWordings(text, reach, at)) {
    if (start === undefined || w.start > start) {
      start = w.start;
    }
  }
  if (start === undefined) {
    return undefined;
  }
  const lead = LEAD_IN.exec(text.slice(reach, start));
  return lead === null ? start : start - lead[0].length;
}

/**
 * Where the look for a radius stated before the position at `at` starts: 120
 * characters back, not before `from`, nor before the start of its sentence.
 */
export function leadStart(text: string, at: number, from: number): number {
  const start = Math.max(from, at - LEAD);
  return start + Math.max(lastEnd(SENTENCE_END, text.slice(start, at)), 0);
}
