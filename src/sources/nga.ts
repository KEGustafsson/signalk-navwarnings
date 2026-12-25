import { warningKey } from "../foundation/key";
import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningObservation
} from "../foundation/model";
import type { SeaRegion } from "../foundation/regions";
import { HOUR_MS, MINUTE_MS, toIso } from "../foundation/time";
import { dateTimeGroupIn, dateTimeGroupMs, SLACK_MS, type DateTimeGroup } from "../text/dtg";
import { readSeriesCancellations, type NavWarnIdentifier } from "../text/identifier";
import { locateText, readTextEnd } from "../text/warning-text";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText } from "./bounded-fetch";

/**
 * The broadcast warnings in force of the U.S. National Geospatial-Intelligence Agency (plan
 * §2.21): NAVAREA IV and XII, which NGA coordinates, and HYDROLANT, HYDROPAC and HYDROARC, its
 * long-range warnings for the waters outside them. Each is one plain text "daily memorandum",
 * `<SERIES> IN FORCE AS OF 091440Z DEC.`, then a notice, then every warning in force, newest
 * first. Read on 2026-12-15 from the files the MSI portal's maintenance page links;
 * `fixtures/nga-msi/` holds that read.
 */
export const NGA_BASE = "https://msi.nga.mil/apology_objects";

/** A work of the U.S. Government, not under copyright in the U.S. (17 U.S.C. § 105). */
const LICENCE =
  "work of the U.S. Government (17 U.S.C. § 105); NGA states no other terms for these files";
const LICENCE_URL = "https://www.law.cornell.edu/uscode/text/17/105";
const ATTRIBUTION =
  "Source: U.S. National Geospatial-Intelligence Agency, Maritime Safety Information, https://msi.nga.mil/; positions, shapes, end times and cancellations read from the text are this plugin's, not NGA's";

export interface NgaSeries {
  readonly descriptor: SourceDescriptor;
  /** The series as the list writes it: `NAVAREA IV`, `HYDROLANT`. */
  readonly series: string;
  /** The file: `DailyMemIV.txt`. */
  readonly file: string;
}

function series(
  id: string,
  written: string,
  file: string,
  area: string,
  serviceArea: SourceDescriptor["serviceArea"],
  region: SeaRegion
): NgaSeries {
  return {
    descriptor: {
      id,
      name: `NGA ${written}`,
      area,
      serviceArea,
      region,
      attribution: ATTRIBUTION,
      licence: LICENCE,
      licenceUrl: LICENCE_URL,
      defaultIntervalMs: 60 * MINUTE_MS
    },
    series: written,
    file: `DailyMem${file}.txt`
  };
}

export const NGA_NAVAREA_IV = series(
  "nga-navarea-iv",
  "NAVAREA IV",
  "IV",
  "NAVAREA IV: the western North Atlantic, the Caribbean and the Gulf of Mexico, to 35W, and the iceberg limit beyond it",
  // The North American Ice Service's iceberg limit runs east of 35W (NAVAREA IV 1190/26 to
  // 65-00N 028-00W).
  [-100, 0, -20, 70],
  "north-america"
);
export const NGA_NAVAREA_XII = series(
  "nga-navarea-xii",
  "NAVAREA XII",
  "XII",
  "NAVAREA XII: the eastern North Pacific, from the Americas to 180, and the western Aleutians",
  // Every longitude: the western Aleutians lie west of 180 (NAVAREA XII 52-43.00N 174-07.00E),
  // and a box here cannot cross it.
  [-180, -10, 180, 70],
  "north-america"
);
export const NGA_HYDROLANT = series(
  "nga-hydrolant",
  "HYDROLANT",
  "LAN",
  "HYDROLANT: NGA's long-range warnings for the Atlantic and its seas outside NAVAREA IV, and Antarctic ice",
  // Its Antarctic iceberg reports reach the South Pacific (HYDROLANT 1279/26, 72-21.00S
  // 108-36.00W), and a box cannot cross 180.
  [-180, -90, 80, 90],
  "oceans"
);
export const NGA_HYDROPAC = series(
  "nga-hydropac",
  "HYDROPAC",
  "PAC",
  "HYDROPAC: NGA's long-range warnings for the Pacific and Indian Oceans outside NAVAREA XII",
  [-180, -90, 180, 90],
  "oceans"
);
export const NGA_HYDROARC = series(
  "nga-hydroarc",
  "HYDROARC",
  "ARC",
  "HYDROARC: NGA's long-range warnings for the Arctic Ocean",
  [-180, 40, 180, 90],
  "oceans"
);

/**
 * A list stamped longer ago than this is not the current one. NGA writes each memorandum daily;
 * this allows one day to be missed.
 */
export const MAX_LIST_AGE_MS = 36 * HOUR_MS;

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const MONTH = `(${MONTHS.join("|")})`;
/**
 * `091347Z DEC 26`: the time a warning was sent, on the line before its heading; also written
 * `041739Z DEC 26.` and, once, `041659 DEC 26.` (HYDROLANT 2457/26), read as UTC like the rest.
 * Other spacing, `UTC` for `Z` and a year of four digits read the same. The spaces after the zone are
 * in its group: two runs of spaces side by side take time growing with the square of a long one.
 */
const SENT = new RegExp(
  String.raw`^(\d{2})(\d{2})(\d{2}) *(?:(?:Z|UTC) *)?${MONTH} *(?:20)?(\d{2})\.?$`
);
/**
 * A time that is mistyped, `1815437Z DEC 26` before HYDROARC 380/26 on 2026-12-22: which digit is
 * wrong is not known, so before a heading it starts the warning and gives no time.
 */
const MISTYPED = /^\d[\d ]{2,8}(?:Z|UTC|GMT)? *[A-Z]{3,9}\.? *(?:\d{2}|\d{4})\.?$/;
/**
 * `NAVAREA IV 1157/21(26).`: the series, number, year and, after it, NGA's subregion. Other
 * spacing and a year of four digits read the same.
 */
const HEADING =
  /^(NAVAREA [IVX]+|HYDROLANT|HYDROPAC|HYDROARC) +(\d{1,4}) ?\/ ?(?:20)?(\d{2}) ?(?:\((\d{1,2}|GEN)\))? ?\.?$/;
/** A line of a series and numbers alone, `NAVAREA IV 1196 26.`: a heading, if not one that reads. */
const HEADING_LIKE = /^(?:NAVAREA *[IVX]+|HYDRO(?:LANT|PAC|ARC)) *\d[\d /().-]*(?:GEN\))?\.?$/;
/** A line that ends in a warning's number, whatever stands before it: `HYROPAC 3799/26.` */
const NUMBERED = /\d{1,4}\/\d{2}\W*$/;
/** A short line of digits and letters: what may stand for the time sent, `2123Z0 DEC 26`. */
const TIME_LIKE = /^\d[\dA-Z ]{4,20}\.?$/;
/**
 * A line that leaves its sentence open, `2. CANCEL` or `CANCEL HYDROPAC 3789/26 AND`: a heading or
 * a time on the next line is that sentence going on, not the start of a warning. Each warning of
 * the ten lists read on 2026-12-15 and 2026-12-22 follows a blank line or a full stop.
 */
const OPEN_SENTENCE =
  /(?:[,&(]|\b(?:CANCELS?|MSG|MESSAGE|AND|OR|TO|OF|IN|BY|AT|ON|FROM|UNTIL|THRU|SEE|REF|PER))$/;
/** The two lines an older warning has in place of the time it was sent. */
const MSGID = /^MSGID\/GENADMIN\/NGA NAVSAFETY WASHINGTON DC\/\/$/;

function groupOf(m: RegExpExecArray): DateTimeGroup {
  return {
    day: Number(m[1]),
    hour: Number(m[2]),
    minute: Number(m[3]),
    month: MONTHS.indexOf(m[4] ?? "") + 1,
    start: 0,
    end: 0
  };
}

/** `NAVAREA IV IN FORCE AS OF 091440Z DEC.` as milliseconds: its latest year not after the read. */
export function stampMs(line: string, written: string, nowMs: number): number | undefined {
  const m = new RegExp(
    String.raw`^${written} IN FORCE AS OF (\d{2})(\d{2})(\d{2})Z ${MONTH}\.$`
  ).exec(line.trim());
  return m === null ? undefined : dateTimeGroupMs(groupOf(m), nowMs, "before");
}

/** One warning of the list: its heading and its text, from the line that starts it. */
export interface Listed {
  readonly series: string;
  readonly number: number;
  readonly yy: string;
  /** The time it was sent, when the list gives one. */
  readonly sentMs?: number;
  readonly text: string;
}

/** The list's warnings, and the first line that does not fit its form. */
export interface NgaList {
  readonly stampMs?: number;
  readonly warnings: Listed[];
  readonly problem?: string;
}

/** How many lines start the warning whose heading is at `i`: 1, 2 or none (0). */
function startLines(lines: readonly string[], i: number): number {
  const before = lines[i - 1] ?? "";
  if (SENT.test(before) || MISTYPED.test(before)) {
    return 1;
  }
  return lines[i - 1] === "RMKS/" && MSGID.test(lines[i - 2] ?? "") ? 2 : 0;
}

/**
 * The time a warning was sent. No warning is sent before the year it is numbered in, but in the
 * last days of December: `020100Z JAN 26` before HYDROPAC 3/27 has the old year, as is easily
 * written in January, and is read in 2027. Read in 2026, an end without a year would have passed
 * before the warning came. Of a December time with the year before its number's, either may be
 * mistyped once the later December has passed; no time is then given.
 */
function sentAt(sent: RegExpExecArray, numbered: number, nowMs: number): number | undefined {
  const group = groupOf(sent);
  const written = 2000 + Number(sent[5]);
  if (written >= numbered) {
    return dateTimeGroupIn(group, written);
  }
  const later = dateTimeGroupIn(group, numbered);
  if (group.month !== 12) {
    return later;
  }
  return later !== undefined && later <= nowMs + SLACK_MS
    ? undefined
    : dateTimeGroupIn(group, numbered - 1);
}

/** The warning from line `start` to before `end`, with its heading at `at`. */
function listedAt(
  lines: readonly string[],
  [start, at, end]: readonly [number, number, number],
  nowMs: number
): Listed {
  const h = HEADING.exec(lines[at] ?? "") as RegExpExecArray;
  const sent = SENT.exec(lines[start] ?? "");
  const sentMs = sent === null ? undefined : sentAt(sent, 2000 + Number(h[3]), nowMs);
  return {
    series: h[1] ?? "",
    number: Number(h[2]),
    yy: h[3] ?? "",
    ...(sentMs === undefined ? {} : { sentMs }),
    text: lines.slice(start, end).join("\n").trim()
  };
}

/**
 * Where the text of the warning before ends: at the start of the next one, whose heading is at
 * `at`, or at a line that does not fit and may start one. That one has no `at` and is not listed:
 * its text is given to no warning, so none takes another's position, end or cancellation.
 */
interface Mark {
  readonly start: number;
  readonly at?: number;
}
interface LineRead {
  readonly mark?: Mark;
  readonly problem?: string;
}

/** Whether line `k` ends what it says: it is blank or ends in a full stop. */
const ended = (lines: readonly string[], k: number): boolean => /(?:^|\.)$/.test(lines[k] ?? "");

/**
 * The first line of the warning whose heading at `i` follows no line that starts it: one of the
 * `MSGID` pair, what may be the time sent, or the heading itself. `undefined` when the line before
 * it has not ended: the heading may then be a part of that line's sentence.
 */
function looseStart(lines: readonly string[], i: number): number | undefined {
  const remarks = lines[i - 1] === "RMKS/" ? i - 1 : i;
  const start = MSGID.test(lines[remarks - 1] ?? "") ? remarks - 1 : remarks;
  if (start < i) {
    return start;
  }
  if (ended(lines, i - 1)) {
    return i;
  }
  return TIME_LIKE.test(lines[i - 1] ?? "") && ended(lines, i - 2) ? i - 1 : undefined;
}

/** A line that is no heading: whether it starts a warning whose heading does not read. */
function unheaded(lines: readonly string[], i: number): LineRead {
  const line = lines[i] ?? "";
  const next = lines[i + 1] ?? "";
  const starts =
    SENT.test(line) || (MISTYPED.test(line) && NUMBERED.test(next))
      ? !HEADING.test(next)
      : MSGID.test(line) && !HEADING.test(lines[i + 2] ?? "");
  if (starts) {
    return { mark: { start: i }, problem: `"${line}" has no warning heading after it` };
  }
  return HEADING_LIKE.test(line)
    ? {
        mark: { start: looseStart(lines, i) ?? i },
        problem: `"${line}" is no warning heading it reads`
      }
    : {};
}

/** Whether line `i` heads a warning, and from which line, and what in it does not fit. */
function lineAt(lines: readonly string[], i: number, written: string): LineRead {
  const line = lines[i] ?? "";
  const heading = HEADING.exec(line);
  const n = heading === null ? 0 : startLines(lines, i);
  if (n === 0 && OPEN_SENTENCE.test(lines[i - 1] ?? "")) {
    return {};
  }
  if (heading === null) {
    return unheaded(lines, i);
  }
  if (n === 0) {
    const start = looseStart(lines, i);
    return {
      mark: start === undefined ? { start: i } : { start, at: i },
      problem: `"${line}" has no time or MSGID line before it`
    };
  }
  const other = heading[1] === written ? undefined : `it lists "${line}", of another series`;
  return { mark: { start: i - n, at: i }, ...(other === undefined ? {} : { problem: other }) };
}

/**
 * The list: its stamp line, then any lines, then each warning from the line that starts it,
 * the time it was sent, mistyped or not, or `MSGID` and `RMKS/`, to the next. Warnings are not
 * always parted by a blank line, so they are found by their headings. A heading with no line to
 * start it, or a time or `MSGID` with no heading after it, is a line that does not fit, and so is
 * a warning of another series: the others are still read, each to that line and not past it. A
 * heading or a time that goes on with the sentence of the line before it is that warning's text.
 */
export function readList(body: string, written: string, nowMs: number): NgaList {
  const lines = body
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd());
  const stamp = stampMs(lines.find((l) => l.trim() !== "") ?? "", written, nowMs);
  const marks: Mark[] = [];
  let problem: string | undefined =
    stamp === undefined ? `it has no "${written} IN FORCE AS OF" stamp` : undefined;
  for (let i = 0; i < lines.length; i += 1) {
    const read = lineAt(lines, i, written);
    if (read.mark !== undefined) {
      marks.push(read.mark);
    }
    problem ??= read.problem;
  }
  // The list has no end mark. Each file read on 2026-12-15 ended with a full stop and a line
  // break: a body cut inside a line, which the transfer did not catch, does not.
  if (!/\.\n\s*$/.test(lines.join("\n"))) {
    problem ??= "it does not end with a whole line";
  }
  const warnings = marks.flatMap(({ start, at }, k) =>
    at === undefined
      ? []
      : [listedAt(lines, [start, at, marks[k + 1]?.start ?? lines.length], nowMs)]
  );
  return {
    ...(stamp === undefined ? {} : { stampMs: stamp }),
    warnings,
    ...(problem === undefined ? {} : { problem })
  };
}

/** One warning as an observation, or the reason it cannot be one. */
export function mapListed(
  s: NgaSeries,
  warning: Listed,
  nowMs: number
): WarningObservation | string {
  const identifier = `${warning.series} ${warning.number}/${warning.yy}`;
  const named = {
    authority: warning.series,
    number: warning.number,
    year: 2000 + Number(warning.yy)
  };
  const key = warningKey(named);
  if (key === undefined) {
    return `"${identifier}" is no warning number`;
  }
  const id: NavWarnIdentifier = { ...named, key };
  // An end without a year is the first such time after the warning was sent, or, with no
  // time sent, after the read.
  const end = readTextEnd(warning.text, id, warning.sentMs, nowMs);
  const location = locateText(warning.text, "en", s.descriptor.serviceArea);
  return {
    key,
    authority: warning.series,
    identifier,
    kind: "navarea",
    text: { en: warning.text },
    ...(warning.sentMs === undefined ? {} : { issued: toIso(warning.sentMs) }),
    ...(end.validUntil === undefined ? {} : { validUntil: end.validUntil }),
    // `CANCEL HYDROPAC 1586/26`, `CANCEL NAVAREA IV 1180/26 AND 1181/26`.
    cancels: [...new Set([...end.cancels, ...readSeriesCancellations(warning.text, key)])],
    geometry: location.geometry,
    ...(location.unlocatedReason === undefined
      ? {}
      : { unlocatedReason: location.unlocatedReason }),
    area: warning.series,
    link: `${NGA_BASE}/${s.file}`
  };
}

/** Why the list is not the whole list in force now, or `undefined` when it is. */
function listProblem(list: NgaList, nowMs: number): string | undefined {
  if (list.problem !== undefined) {
    return list.problem;
  }
  if (list.warnings.length === 0) {
    return "it holds no warning";
  }
  const keys = new Set(list.warnings.map((w) => `${w.number}/${w.yy}`));
  if (keys.size !== list.warnings.length) {
    return "it lists a warning twice";
  }
  if (list.stampMs !== undefined && nowMs - list.stampMs >= MAX_LIST_AGE_MS) {
    return `it is in force as of ${toIso(list.stampMs)}, 36 h ago or more`;
  }
  return undefined;
}

export function makeNga(s: NgaSeries): SourceAdapter {
  const id = s.descriptor.id;
  const label = `the NGA ${s.series} list`;
  async function read(ctx: ReadContext): Promise<SourceRead> {
    const fetched = await fetchText(`${NGA_BASE}/${s.file}`, ctx, label);
    if (!fetched.ok) {
      return incomplete(id, ctx.now(), fetched.failure);
    }
    const nowMs = ctx.now();
    const list = readList(fetched.body, s.series, nowMs);
    const warnings: WarningObservation[] = [];
    const unmapped: string[] = [];
    for (const w of list.warnings) {
      const mapped = mapListed(s, w, nowMs);
      if (typeof mapped === "string") {
        unmapped.push(mapped);
      } else {
        warnings.push(mapped);
      }
    }
    const problem = listProblem(list, nowMs);
    const failure: ReadFailure | undefined =
      problem !== undefined
        ? { kind: "completenessMarker", detail: `${label}: ${problem}` }
        : unmapped.length > 0
          ? {
              kind: "unmappedItems",
              detail: `${label}: ${unmapped.length} items not understood, first: ${unmapped[0] ?? ""}`
            }
          : undefined;
    return failure === undefined
      ? { outcome: "complete", sourceId: id, at: toIso(nowMs), warnings }
      : incomplete(id, nowMs, failure, warnings);
  }
  return { descriptor: s.descriptor, read };
}

export const ngaNavareaIv: SourceAdapter = makeNga(NGA_NAVAREA_IV);
export const ngaNavareaXii: SourceAdapter = makeNga(NGA_NAVAREA_XII);
export const ngaHydrolant: SourceAdapter = makeNga(NGA_HYDROLANT);
export const ngaHydropac: SourceAdapter = makeNga(NGA_HYDROPAC);
export const ngaHydroarc: SourceAdapter = makeNga(NGA_HYDROARC);
