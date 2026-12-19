import { warningKey, type WarningKey } from "../foundation/key";
import { END_SOURCE, endGroupFrom, type DateTimeGroup } from "./dtg";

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

/** `WILL CANCEL`, `SHALL CANCEL`, `DO NOT CANCEL`: a cancel word that does not cancel now. */
const NOT_NOW_BEFORE = /\b(?:WILL|SHALL|NOT|NEVER)\s+$/;
/**
 * A time after the warnings cancelled: `AT 121200 UTC`, `ON 12 DEC`, `FROM 1200`, `WEF 121200Z`,
 * `WITH EFFECT FROM ...`, or a date-time group at once (`121200 UTC`).
 */
const TIMED_AFTER =
  /^[\s,.]*(?:(?:AT|ON|FROM|AFTER|WEF|W\.E\.F\.|EFFECTIVE(?:\s+FROM)?|WITH\s+EFFECT\s+FROM)\s+(?:[A-Z]+\s+){0,2}\d|\d{4,6}\s*(?:UTC|Z)\b)/;

/**
 * Whether the cancel wording of `text` at `start` to `end` cancels when the message is read. A
 * cancellation said to come (`WILL CANCEL`), refused (`DO NOT CANCEL`), or set for a time is not
 * taken: the warning stays in force until its source stops listing it, never ends early (plan §5).
 */
export function cancelsNow(text: string, start: number, end: number): boolean {
  return (
    !NOT_NOW_BEFORE.test(text.slice(Math.max(0, start - 16), start)) &&
    !TIMED_AFTER.test(text.slice(end, end + 48))
  );
}

/** The keys of the warnings that `text` cancels. */
export function readCancelledWarnings(text: string, own: NavWarnIdentifier): WarningKey[] {
  const keys = new Set<WarningKey>();
  for (const m of text.matchAll(CANCEL_WARNINGS)) {
    if (!cancelsNow(text, m.index, m.index + m[0].length)) {
      continue;
    }
    const named = (m[1] ?? "").trim();
    const authority = named === "" ? own.authority.replace(/ NAV WARN$/, "") : named;
    for (const n of (m[2] ?? "").matchAll(NUMBERS)) {
      const id = identifier(authority, n[1] ?? "", n[2], n[3] ?? "");
      if (id !== undefined && id.key !== own.key) {
        keys.add(id.key);
      }
    }
  }
  return [...keys];
}

// `CANCEL THIS MSG 091100 UTC DEC`, `CANCEL THIS MSG ON 081300 UTC DEC`,
// `CANCEL MESSAGE 312200 UTC DEC`, `CANCEL 071300 UTC DEC`, and the forms of `END_SOURCE`:
// `CANCEL THIS MESSAGE 122059Z JAN 27`, `CANCEL THIS MSG 152200 DEC 26 UTC`. `CANCELLED` is
// no cancel word: HHI's "IS CANCELLED AFTER FIRST BROADCAST" names a time that has not come.
const CANCEL_AT = new RegExp(
  String.raw`\bCANCEL(?:\s+THIS)?(?:\s+(?:MSG|MESSAGE|WARNING))?(?:\s+(?:ON|AT))?\s+${END_SOURCE}`,
  "g"
);

/** The times at which `text` says it ends, in order. */
export function readCancelTimes(text: string): DateTimeGroup[] {
  return [...text.matchAll(CANCEL_AT)].map((m) => {
    const group = endGroupFrom(m, 1, m.index);
    const offset = m[0].search(/\d{6}/);
    return { ...group, start: m.index + offset, end: m.index + m[0].length };
  });
}

/**
 * The series a cancellation names without `NAV WARN`, each with the authority its keys are made
 * from: `CANCEL NAVAREA III 0122/22` is `NAVAREAIII-122-2022`, `CANCEL AUSCOAST WARNING 380/26`
 * `AUSCOASTWARNING-380-2026`, `CANCEL SEA SAFETY MESSAGE 038/26` `SEASAFETYMESSAGE-38-2026`,
 * `CANCEL WZ 689/26` `WZ-689-2026`, `CANCEL HYDROPAC 1586/26` `HYDROPAC-1586-2026`. The keys are
 * those the adapters of these series make.
 */
const SERIES: readonly (readonly [written: string, authority: (m: RegExpMatchArray) => string])[] =
  [
    [String.raw`NAVAREA\s+([IVX]{1,5})`, (m) => `NAVAREA ${m[1] ?? ""}`],
    [String.raw`AUSCOAST(?:\s+WARNINGS?)?`, () => "AUSCOAST WARNING"],
    [String.raw`SEA\s+SAFETY\s+MESSAGES?`, () => "SEA SAFETY MESSAGE"],
    [String.raw`WZ`, () => "WZ"],
    [String.raw`HYDRO(LANT|PAC|ARC)`, (m) => `HYDRO${m[1] ?? ""}`]
  ];
const SERIES_NUMBER = String.raw`(\d{1,4})\/(\d{4}|\d{2})(?!\d)`;
const SERIES_NUMBERS = new RegExp(SERIES_NUMBER, "g");
const CANCEL_SERIES = SERIES.map(
  ([written, authority]) =>
    [
      new RegExp(
        String.raw`\bCANCEL\s+${written}\s+(?<numbers>(?:${SERIES_NUMBER}(?:\s*(?:,|AND|&)\s*)?)+)`,
        "g"
      ),
      authority
    ] as const
);

/**
 * The keys of the warnings `text` cancels by series (`CANCEL NAVAREA XIX 143/26`, `CANCEL
 * AUSCOAST WARNING 380/26 AND 381/26`, `CANCEL WZ 689/26`), never `own`: a warning does not
 * cancel itself. `text` is read in upper case; `CANCELLED` is no cancel word.
 */
export function readSeriesCancellations(text: string, own: WarningKey): WarningKey[] {
  const keys = new Set<WarningKey>();
  const upper = text.toUpperCase();
  for (const [pattern, authority] of CANCEL_SERIES) {
    for (const m of upper.matchAll(pattern)) {
      if (!cancelsNow(upper, m.index, m.index + m[0].length)) {
        continue;
      }
      for (const n of (m.groups?.numbers ?? "").matchAll(SERIES_NUMBERS)) {
        const year = (n[2] ?? "").length === 2 ? 2000 + Number(n[2]) : Number(n[2]);
        const key = warningKey({ authority: authority(m), number: Number(n[1]), year });
        if (key !== undefined && key !== own) {
          keys.add(key);
        }
      }
    }
  }
  return [...keys];
}
