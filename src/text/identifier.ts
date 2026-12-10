import { warningKey, type WarningKey } from "../foundation/key";
import { DTG_SOURCE, groupFrom, type DateTimeGroup } from "./dtg";

/** `<AUTHORITY> NAV WARN nnn/yy`, as a coastal warning names itself (plan §5). */
export interface NavWarnIdentifier {
  /** `DANISH NAV WARN`: the issuing service as the identifier writes it. */
  readonly authority: string;
  /** `T` for a number written `074(T)/26`. */
  readonly series?: string;
  readonly number: number;
  /** Four digits. */
  readonly year: number;
  readonly key: WarningKey;
}

function yearOf(written: string): number {
  return written.length === 2 ? 2000 + Number(written) : Number(written);
}

/** A number as `nnn/yy`, `nnn/yyyy` or `nnn(T)/yy`. Groups: number, series, year. */
const NUMBER = String.raw`(\d{1,4})(?:\(([A-Z])\))?\/(\d{4}|\d{2})(?!\d)`;
const IDENTIFIER = new RegExp(String.raw`^([A-Z][A-Z .'-]*?) NAV WARN ${NUMBER}$`);

function identifier(
  authority: string,
  number: string,
  series: string | undefined,
  year: string
): NavWarnIdentifier | undefined {
  const name = `${authority.trim()} NAV WARN`;
  const id = {
    authority: name,
    ...(series === undefined ? {} : { series }),
    number: Number(number),
    year: yearOf(year)
  };
  const key = warningKey(id);
  return key === undefined ? undefined : { ...id, key };
}

/** The identifier `DANISH NAV WARN 473/26`, with any run of white space read as one space. */
export function readIdentifier(written: string): NavWarnIdentifier | undefined {
  const m = IDENTIFIER.exec(written.replace(/\s+/g, " ").trim().toUpperCase());
  return m === null ? undefined : identifier(m[1] ?? "", m[2] ?? "", m[3], m[4] ?? "");
}

/**
 * A word before `CANCEL` that makes it no cancellation now: `DOES NOT CANCEL`,
 * `MAY CANCEL`, `WILL CANCEL`, `TO CANCEL`. Such a text keeps the warnings it
 * names, and its own end, as they were.
 */
const NOT_NOW =
  /\b(?:NOT|NO|CANNOT|MAY|MIGHT|WILL|WOULD|SHALL|SHOULD|COULD|CAN|IF|TO|UNLESS|WHEN)\s+$/;

function notNow(text: string, at: number): boolean {
  return NOT_NOW.test(text.slice(Math.max(0, at - 24), at));
}

// `CANCEL NAV WARN 516/26`, `CANCEL LITHUANIAN NAV WARN 074(T)/26`,
// `CANCEL NAV WARN 516/26 AND 517/26`.
const CANCEL_WARNINGS = /\bCANCEL\s+((?:[A-Z][A-Z'-]*\s+){0,3}?)NAV\s+WARN(?:INGS?|S)?\s+/g;
const LISTED = new RegExp(NUMBER, "y");
// A number that is a distance or a size, `10/26 NM`, ends the list before it.
const MEASURE = /^\s*(?:NM|NMI|M|KM|CABLES?|METRES?|METERS?|FT|FEET|KN|KNOTS?|DEG|°)(?![A-Z])/;
const LIST_GAP = /\s*(?:,|AND\b|&)\s*/y;
// A list followed by a time or a condition is a cancellation to come, or one that may not come.
const LATER = /^\s*(?:ON|AT|WHEN|FROM|BY|IF|UNTIL|AFTER|BEFORE|WILL|\d)(?![A-Z])/;

/** The numbers of the list at `at`, `[]` when the list says the cancellation is not now. */
function listedNumbers(text: string, at: number): RegExpExecArray[] {
  const numbers: RegExpExecArray[] = [];
  let next = at;
  for (;;) {
    LISTED.lastIndex = next;
    const n = LISTED.exec(text);
    if (n === null || MEASURE.test(text.slice(LISTED.lastIndex, LISTED.lastIndex + 8))) {
      break;
    }
    numbers.push(n);
    next = LISTED.lastIndex;
    LIST_GAP.lastIndex = next;
    if (LIST_GAP.exec(text) === null) {
      break;
    }
    next = LIST_GAP.lastIndex;
  }
  const last = numbers.at(-1);
  const end = last === undefined ? at : last.index + last[0].length;
  return LATER.test(text.slice(end, end + 8)) ? [] : numbers;
}

/**
 * The keys of the warnings that `text` cancels now. Without an authority of its
 * own the cancellation is the warning's own authority's. A warning in a series of
 * its own, such as a Danish local warning, does not say by a bare number whether it
 * means its own series or the authority's main one, so such a number cancels
 * nothing: a warning leaves only on a cancellation that names it (invariant 1).
 */
export function readCancelledWarnings(text: string, own: NavWarnIdentifier): WarningKey[] {
  const keys = new Set<WarningKey>();
  for (const m of text.matchAll(CANCEL_WARNINGS)) {
    const named = (m[1] ?? "").trim();
    if (notNow(text, m.index) || (named === "" && own.series !== undefined)) {
      continue;
    }
    const authority = named === "" ? own.authority.replace(/ NAV WARN$/, "") : named;
    for (const n of listedNumbers(text, m.index + m[0].length)) {
      const id = identifier(authority, n[1] ?? "", n[2], n[3] ?? "");
      if (id !== undefined && id.key !== own.key) {
        keys.add(id.key);
      }
    }
  }
  return [...keys];
}

// `CANCEL THIS MSG 091100 UTC DEC`, `CANCEL THIS MSG ON 081300 UTC DEC`,
// `CANCEL MESSAGE 312200 UTC DEC`, `CANCEL 071300 UTC DEC`.
const CANCEL_AT = new RegExp(
  String.raw`\bCANCEL(\s+THIS)?(?:\s+(?:MSG|MESSAGE|WARNING))?(?:\s+(?:ON|AT))?\s+${DTG_SOURCE}`,
  "g"
);
// `091100 UTC DEC OR 121200 UTC DEC`: the later of the two can be the end.
const OR_LATER = new RegExp(String.raw`^\s*OR\s+${DTG_SOURCE}`);
// `NAV WARN 516/26 CANCEL 051300 UTC DEC` is about warning 516, not this one.
const NAMED_BEFORE = new RegExp(String.raw`${NUMBER}\s*$`);

/**
 * The times at which `text` says it ends, in order. A time after `MAY CANCEL` or
 * `DOES NOT CANCEL`, or after another warning's number, is not this warning's end.
 */
export function readCancelTimes(text: string): DateTimeGroup[] {
  const groups: DateTimeGroup[] = [];
  for (const m of text.matchAll(CANCEL_AT)) {
    const before = text.slice(Math.max(0, m.index - 16), m.index);
    if (notNow(text, m.index) || (m[1] === undefined && NAMED_BEFORE.test(before))) {
      continue;
    }
    const group = groupFrom(m, 2, m.index);
    const offset = m[0].search(/\d{6}/);
    const end = m.index + m[0].length;
    groups.push({ ...group, start: m.index + offset, end });
    const or = OR_LATER.exec(text.slice(end));
    if (or !== null) {
      const at = end + or[0].search(/\d{6}/);
      groups.push({ ...groupFrom(or, 1, at), start: at, end: end + or[0].length });
    }
  }
  return groups;
}
