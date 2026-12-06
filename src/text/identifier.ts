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

// `CANCEL NAV WARN 516/26`, `CANCEL LITHUANIAN NAV WARN 074(T)/26`,
// `CANCEL NAV WARN 516/26 AND 517/26`. Without an authority of its own the
// cancellation is the warning's own authority's.
const CANCEL_WARNINGS = new RegExp(
  String.raw`\bCANCEL\s+((?:[A-Z][A-Z'-]*\s+){0,3}?)NAV\s+WARN(?:INGS?|S)?\s+((?:${NUMBER}(?:\s*(?:,|AND|&)\s*)?)+)`,
  "g"
);
const NUMBERS = new RegExp(NUMBER, "g");

/** The keys of the warnings that `text` cancels. */
export function readCancelledWarnings(text: string, own: NavWarnIdentifier): WarningKey[] {
  const keys: WarningKey[] = [];
  for (const m of text.matchAll(CANCEL_WARNINGS)) {
    const named = (m[1] ?? "").trim();
    const authority = named === "" ? own.authority.replace(/ NAV WARN$/, "") : named;
    for (const n of (m[2] ?? "").matchAll(NUMBERS)) {
      const id = identifier(authority, n[1] ?? "", n[2], n[3] ?? "");
      if (id !== undefined && id.key !== own.key && !keys.includes(id.key)) {
        keys.push(id.key);
      }
    }
  }
  return keys;
}

// `CANCEL THIS MSG 091100 UTC DEC`, `CANCEL THIS MSG ON 081300 UTC DEC`,
// `CANCEL MESSAGE 312200 UTC DEC`, `CANCEL 071300 UTC DEC`.
const CANCEL_AT = new RegExp(
  String.raw`\bCANCEL(?:\s+THIS)?(?:\s+(?:MSG|MESSAGE|WARNING))?(?:\s+(?:ON|AT))?\s+${DTG_SOURCE}`,
  "g"
);

/** The times at which `text` says it ends, in order. */
export function readCancelTimes(text: string): DateTimeGroup[] {
  return [...text.matchAll(CANCEL_AT)].map((m) => {
    const group = groupFrom(m, 1, m.index);
    const offset = m[0].search(/\d{6}/);
    return { ...group, start: m.index + offset, end: m.index + m[0].length };
  });
}
