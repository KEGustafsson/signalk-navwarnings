import { warningKey } from "../foundation/key";
import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningObservation
} from "../foundation/model";
import { HOUR_MS, MINUTE_MS, toIso } from "../foundation/time";
import type { NavWarnIdentifier } from "../text/identifier";
import { locateText, readTextEnd } from "../text/warning-text";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText } from "./bounded-fetch";
import { BR_SOURCE, decodeHtml, slices, withoutTags } from "./html";

/**
 * Peru's NAVAREA XVI warnings (plan §2.2), from the page of the Dirección de Hidrografía y
 * Navegación. The page holds the last twelve "MESSAGE IN FORCE" bulletins, two a day at
 * 0500 and 1700 UTC on 2026-12-12. Each is a NAVTEX-style message, `ZCZC` to `NNNN`, that
 * names the year and the numbers in force (`IN FORCE:2026`, `SERIE:108 110`; `SERIE:110-113`
 * names 110 and 113) and then gives the text of each of those warnings under its heading, `NAVAREA XVI 110/26`. The
 * newest bulletin is the list in force. Markup as read on 2026-12-12
 * and 2026-12-22; `fixtures/dhn-navarea-xvi/` holds both reads. The site states no terms of use.
 */
export const DHN_PAGE = "https://www.dhn.mil.pe/portal/navarea/radioavisos-warnings";

export const DHN_NAVAREA_XVI: SourceDescriptor = {
  id: "dhn-navarea-xvi",
  name: "DHN Peru NAVAREA XVI",
  area: "NAVAREA XVI: the South-East Pacific off Peru",
  serviceArea: [-125, -25, -65, 5],
  attribution: "Dirección de Hidrografía y Navegación (DIHIDRONAV), Marina de Guerra del Perú",
  licence: "terms not stated by the service",
  licenceUrl: DHN_PAGE,
  region: "south-america",
  defaultIntervalMs: 60 * MINUTE_MS
};

const LABEL = "the DHN NAVAREA XVI page";
const AUTHORITY = "NAVAREA XVI";
/**
 * A newest bulletin older than this is not the current list. On 2026-12-12 the page held
 * one bulletin every 12 hours; this allows two to be missed.
 */
export const MAX_BULLETIN_AGE_MS = 36 * HOUR_MS;

/** English and Spanish month abbreviations: the texts write `DEC` and `DIC`. */
const MONTHS: Readonly<Record<string, number>> = {
  JAN: 1,
  ENE: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  ABR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  AGO: 8,
  SEP: 9,
  SET: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
  DIC: 12
};

/** One accordion entry: its title and the lines of its message. */
interface Entry {
  readonly title: string;
  readonly lines: readonly string[];
}

/** An entry's title and date, read. */
interface Dated extends Entry {
  readonly number: number;
  readonly year: number;
  readonly dateMs: number;
}

/** One warning of the newest bulletin: its heading and its text from the heading on. */
interface Listed {
  readonly number: number;
  readonly yy: string;
  readonly text: string;
}

const LINE_BREAK = new RegExp(String.raw`${BR_SOURCE}[ \t]*(?:\r\n?|\n)?`, "gi");

/**
 * The text of a message as a browser shows it: a `<br />` and the line break written after
 * it are one line break; other tags are dropped in one forward read.
 */
function linesOf(html: string): string[] {
  return decodeHtml(withoutTags(html.replace(LINE_BREAK, "\n")))
    .replace(/\r\n?/g, "\n")
    .split("\n");
}

const TITLE_OPEN = '<div class="accordion-title">';
const CONTENT_OPEN = '<div class="accordion-content">';

/**
 * The inside of each `open` entry, or `undefined` when one does not end. An entry holds no
 * `<div>`, so it ends at the first `</div>` and before the next `<div` opens: an entry that
 * does not end would otherwise take the next one's close, or the page's, as its own.
 */
function closed(html: string, open: string): { inner: string }[] | undefined {
  const entries: { inner: string }[] = [];
  for (let at = html.indexOf(open); at >= 0; at = html.indexOf(open, at + open.length)) {
    const body = at + open.length;
    const close = html.indexOf("</div>", body);
    const next = html.indexOf("<div", body);
    if (close < 0 || (next >= 0 && next < close)) {
      return undefined;
    }
    entries.push({ inner: html.slice(body, close) });
  }
  return entries;
}

/**
 * Every entry of the page's accordion, each title with its message, or why they do not pair.
 * An entry that does not end, which may be the newest bulletin, would leave an older one
 * read as the list in force, so it leaves the page unread.
 */
function entriesOf(html: string): Entry[] | string {
  const titles = closed(html, TITLE_OPEN);
  const contents = closed(html, CONTENT_OPEN);
  if (titles === undefined || contents === undefined) {
    return "a bulletin on the page does not end";
  }
  if (titles.length === 0) {
    return "the page lists no bulletin";
  }
  if (titles.length !== contents.length) {
    return `the page has ${titles.length} bulletin titles and ${contents.length} bulletins`;
  }
  return titles.map((t, i) => ({
    title: decodeHtml(t.inner).replace(/\s+/g, " ").trim(),
    lines: linesOf(contents[i]?.inner ?? "")
  }));
}

const TITLE = /^(\d{1,4})-(\d{4}) MESSAGE IN FORCE$/;
const DATE = /^DATE:\s*([A-Z]{3})\s+(\d{1,2})\s+(\d{4})\s+TIME\s+(\d{2})(\d{2})\s+UTC$/;

/** `DATE:DEC 12 2026 TIME 0500 UTC` as milliseconds, or `undefined` when it is no time. */
export function bulletinDateMs(line: string): number | undefined {
  const m = DATE.exec(line.trim());
  const month = m === null ? undefined : MONTHS[m[1] ?? ""];
  if (m === null || month === undefined) {
    return undefined;
  }
  const [day, year, hour, minute] = [m[2], m[3], m[4], m[5]].map(Number) as [
    number,
    number,
    number,
    number
  ];
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(hour, minute, 0, 0);
  const valid =
    d.getUTCMonth() === month - 1 && d.getUTCDate() === day && hour <= 23 && minute <= 59;
  return valid ? d.getTime() : undefined;
}

/** The entry's title and date, or why it cannot be dated. */
function dated(entry: Entry): Dated | string {
  const title = TITLE.exec(entry.title);
  const dateLine = entry.lines.find((line) => line.startsWith("DATE:"));
  const dateMs = dateLine === undefined ? undefined : bulletinDateMs(dateLine);
  if (title === null || dateMs === undefined) {
    return `the bulletin "${entry.title}" has no title or date that reads`;
  }
  return { ...entry, number: Number(title[1]), year: Number(title[2]), dateMs };
}

/**
 * The newest bulletin: the latest date, which must also be the highest number of the
 * latest year; no two bulletins share a date. Any doubt leaves the page unread.
 */
function newestOf(entries: readonly Entry[]): Dated | string {
  let newest: Dated | undefined;
  const dates = new Set<number>();
  for (const entry of entries) {
    const d = dated(entry);
    if (typeof d === "string") {
      return d;
    }
    if (dates.has(d.dateMs)) {
      return `two bulletins are dated ${toIso(d.dateMs)}`;
    }
    dates.add(d.dateMs);
    if (newest === undefined || d.dateMs > newest.dateMs) {
      newest = d;
    }
  }
  if (newest === undefined) {
    return "the page lists no bulletin";
  }
  const rank = (b: { number: number; year: number }): number => b.year * 10_000 + b.number;
  const top = rank(newest);
  const later = entries.find((e) => {
    const t = TITLE.exec(e.title);
    return t !== null && rank({ number: Number(t[1]), year: Number(t[2]) }) > top;
  });
  return later === undefined
    ? newest
    : `the bulletin "${later.title}" has a higher number than the latest dated one`;
}

interface Field {
  readonly value: string;
  readonly at: number;
}

/** The value of the one line that starts with `name`, or why there is not one. */
function field(lines: readonly string[], name: string): Field | string {
  const at = lines.findIndex((line) => line.startsWith(name));
  if (at < 0 || lines.findIndex((line, i) => i > at && line.startsWith(name)) >= 0) {
    return `the newest bulletin does not have one "${name}" line`;
  }
  return { value: (lines[at] ?? "").slice(name.length).trim(), at };
}

/** The bulletin's `NRO:`, `IN FORCE:` and `SERIE:` lines, each once, or why not. */
function fields(lines: readonly string[]): { nro: Field; year: Field; serie: Field } | string {
  const nro = field(lines, "NRO:");
  const year = field(lines, "IN FORCE:");
  const serie = field(lines, "SERIE:");
  if (typeof nro === "string") {
    return nro;
  }
  if (typeof year === "string") {
    return year;
  }
  return typeof serie === "string" ? serie : { nro, year, serie };
}

const HEADING = /^NAVAREA XVI (\d{1,4})\/(\d{2})$/;

/** The year and the numbers the newest bulletin says are in force. */
interface Named {
  readonly year: number;
  readonly numbers: readonly number[];
}

/** The newest bulletin's warnings, and why they are not known to be all in force, if so. */
interface InForce {
  readonly warnings: readonly Listed[];
  /**
   * Whether the warnings are the numbers the bulletin names. If not, one's heading may not have
   * read, and its text then stands under the warning before it.
   */
  readonly matched: boolean;
  readonly problem?: string;
}

/**
 * Numbers parted by spaces or by a hyphen. The hyphen parts two numbers and is no range: the
 * bulletins 705 to 712-2026 write `SERIE:110-113` and give the texts of 110 and 113 only.
 * `mismatch` holds the numbers to the warnings the bulletin gives, so a range read as its two
 * ends is a list that does not match, never a shorter one that does.
 */
const NUMBERS = /^\d{1,4}(?:(?:\s+|\s*-\s*)\d{1,4})*$/;

/** The year and numbers in force from the bulletin's three lines, or why they do not read. */
function named(bulletin: Dated, lines: readonly string[]): (Named & { at: number }) | string {
  const read = fields(lines);
  if (typeof read === "string") {
    return read;
  }
  const { nro, year, serie } = read;
  // As numbers: `NRO:001` is the bulletin `1-2027`.
  if (
    !/^\d{1,4}$/.test(nro.value) ||
    Number(nro.value) !== bulletin.number ||
    !/^\d{4}$/.test(year.value)
  ) {
    return `the newest bulletin's NRO "${nro.value}" or IN FORCE "${year.value}" does not read`;
  }
  return NUMBERS.test(serie.value)
    ? {
        year: Number(year.value),
        numbers: serie.value.split(/[\s-]+/).map(Number),
        at: serie.at
      }
    : `the newest bulletin's SERIE "${serie.value}" is not a list of numbers`;
}

/**
 * The bulletin's message, `ZCZC` to `NNNN`: its number, the year and numbers in force,
 * then only blank lines and warnings, each from its heading to the next heading or `NNNN`.
 * A number, year or SERIE line that does not read leaves the list not known to be whole; the
 * warnings are read all the same, from the first heading on.
 */
function inForce(bulletin: Dated): InForce | string {
  const start = bulletin.lines.findIndex((line) => line.trim() === "ZCZC");
  const end = bulletin.lines.findIndex((line, i) => i > start && line.trim() === "NNNN");
  const date = bulletin.lines.findIndex((line) => line.startsWith("DATE:"));
  if (start < 0 || end < 0 || date < start || date > end) {
    return "the newest bulletin is not a whole message from ZCZC to NNNN";
  }
  // Only the message's own lines: a field outside ZCZC to NNNN is no field of it.
  const lines = bulletin.lines.slice(start + 1, end);
  const list = named(bulletin, lines);
  if (typeof list === "string") {
    return { warnings: listed(lines).warnings, matched: false, problem: list };
  }
  const { warnings, before } = listed(lines.slice(list.at + 1));
  const wrong = mismatch(list, warnings);
  const problem = before ?? wrong;
  return { warnings, matched: wrong === undefined, ...(problem === undefined ? {} : { problem }) };
}

/**
 * The warnings of a bulletin's body: blank lines, then each heading and its lines. Text
 * before the first heading is returned as `before`; the warnings are still read.
 */
function listed(body: readonly string[]): { warnings: Listed[]; before?: string } {
  const warnings: { number: number; yy: string; lines: string[] }[] = [];
  let before: string | undefined;
  for (const line of body) {
    const heading = HEADING.exec(line.trim());
    const current = warnings[warnings.length - 1];
    if (heading !== null) {
      warnings.push({ number: Number(heading[1]), yy: heading[2] ?? "", lines: [line.trim()] });
    } else if (current !== undefined) {
      current.lines.push(line);
    } else if (line.trim() !== "") {
      before ??= `the newest bulletin holds "${line.trim().slice(0, 60)}" before its first warning`;
    }
  }
  return {
    warnings: warnings.map((w) => ({
      number: w.number,
      yy: w.yy,
      text: w.lines.join("\n").trim()
    })),
    ...(before === undefined ? {} : { before })
  };
}

/**
 * Why the bulletin is not the whole list in force, or `undefined` when it is: its
 * warnings are of the year in force and are the numbers it names, each once.
 */
function mismatch(list: Named, warnings: readonly Listed[]): string | undefined {
  const yy = String(list.year % 100).padStart(2, "0");
  const other = warnings.find((w) => w.yy !== yy);
  if (other !== undefined) {
    return `NAVAREA XVI ${other.number}/${other.yy} is not of the year in force, ${list.year}`;
  }
  const numbers = [...new Set(list.numbers)].sort((a, b) => a - b);
  const given = warnings.map((w) => w.number).sort((a, b) => a - b);
  if (numbers.length !== list.numbers.length || new Set(given).size !== given.length) {
    return "the newest bulletin names or gives a warning twice";
  }
  if (numbers.length === 0 || numbers.join(" ") !== given.join(" ")) {
    return `the newest bulletin names ${numbers.join(" ")} in force and gives ${given.join(" ")}`;
  }
  return undefined;
}

/** The lines between the heading and the chart numbers (`HIDRONAV-2235`): `PERU, CALLAO PORT`. */
function localityOf(text: string): string | undefined {
  const lines = text.split("\n").slice(1);
  const charts = lines.findIndex((line) => line.startsWith("HIDRONAV"));
  const place = lines
    .slice(0, charts)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return charts <= 0 || place.length === 0 ? undefined : place.join(", ");
}

/**
 * The year of a heading's `yy`: the latest year ending in it, not after the year after the
 * bulletin's date, so `1/27` in a bulletin of 31 December 2026 is of 2027. The `IN FORCE:`
 * year is not asked: it may not read, and a warning of another year keeps its own key either
 * way, so it never stands in for this year's.
 */
export function headingYear(yy: string, bulletinYear: number): number {
  const latest = bulletinYear + 1;
  const year = latest - (latest % 100) + Number(yy);
  return year > latest ? year - 100 : year;
}

const MAYBE_ANOTHERS =
  "the bulletin's warnings are not the numbers it names, so a position in this text may be another warning's";

/**
 * One warning of the bulletin as an observation, or the reason it cannot be one. The
 * bulletin gives no issue time; `nowMs`, the time of the read, places an end time
 * without a year. Of a bulletin whose warnings are not `matched` with its numbers, no end or
 * cancellation is taken, and no position of a text with a blank line in it, which parts two
 * warnings: they may be another's. The store then keeps the shapes it holds.
 */
export function mapListed(
  warning: Listed,
  year: number,
  nowMs: number,
  matched = true
): WarningObservation | string {
  const identifier = `NAVAREA XVI ${warning.number}/${warning.yy}`;
  const named = { authority: AUTHORITY, number: warning.number, year };
  const key = warningKey(named);
  if (key === undefined) {
    return `"${identifier}" is no warning number`;
  }
  if (!warning.text.includes("\n")) {
    return `${identifier} has no text`;
  }
  const id: NavWarnIdentifier = { ...named, key };
  const location =
    matched || !/\n[ \t]*\n/.test(warning.text)
      ? locateText(warning.text, "en", DHN_NAVAREA_XVI.serviceArea)
      : { geometry: [], unlocatedReason: MAYBE_ANOTHERS };
  const end = matched ? readTextEnd(warning.text, id, undefined, nowMs) : { cancels: [] };
  const locality = localityOf(warning.text);
  return {
    key,
    authority: AUTHORITY,
    identifier,
    kind: "navarea",
    text: { en: warning.text },
    ...(end.validUntil === undefined ? {} : { validUntil: end.validUntil }),
    cancels: end.cancels,
    geometry: location.geometry,
    ...(location.unlocatedReason === undefined
      ? {}
      : { unlocatedReason: location.unlocatedReason }),
    area: AUTHORITY,
    ...(locality === undefined ? {} : { locality }),
    link: DHN_PAGE
  };
}

/**
 * The newest bulletin's warnings, or why the page gives none that can be trusted whole. A page
 * that does not end after its bulletins, an old bulletin, or one whose number, year or SERIE
 * does not read or whose warnings are not the numbers it names still gives its warnings, with
 * the reason. `year` is that of the bulletin's date.
 */
function currentList(
  html: string,
  nowMs: number
): { warnings: readonly Listed[]; matched: boolean; year: number; problem?: string } {
  const ends = html.trimEnd().toLowerCase().endsWith("</html>");
  const entries = entriesOf(html);
  const newest = typeof entries === "string" ? entries : newestOf(entries);
  if (typeof newest === "string") {
    return {
      warnings: [],
      matched: false,
      year: 0,
      problem: ends ? newest : "the page does not end"
    };
  }
  const list = inForce(newest);
  const year = new Date(newest.dateMs).getUTCFullYear();
  if (typeof list === "string") {
    return { warnings: [], matched: false, year, problem: list };
  }
  const old =
    nowMs - newest.dateMs >= MAX_BULLETIN_AGE_MS
      ? `the newest bulletin, ${newest.title.replace(" MESSAGE IN FORCE", "")} of ${toIso(newest.dateMs)}, is 36 h old or more`
      : undefined;
  const problem = ends ? (old ?? list.problem) : "the page does not end";
  const { warnings, matched } = list;
  return { warnings, matched, year, ...(problem === undefined ? {} : { problem }) };
}

async function read(ctx: ReadContext): Promise<SourceRead> {
  const id = DHN_NAVAREA_XVI.id;
  const fetched = await fetchText(DHN_PAGE, ctx, LABEL);
  if (!fetched.ok) {
    return incomplete(id, ctx.now(), fetched.failure);
  }
  const nowMs = ctx.now();
  const { warnings: given, matched, year, problem } = currentList(fetched.body, nowMs);
  const warnings: WarningObservation[] = [];
  const unmapped: string[] = [];
  for (const w of given) {
    const mapped = mapListed(w, headingYear(w.yy, year), nowMs, matched);
    if (typeof mapped === "string") {
      unmapped.push(mapped);
    } else {
      warnings.push(mapped);
    }
  }
  const failure: ReadFailure | undefined =
    problem !== undefined
      ? { kind: "completenessMarker", detail: `${LABEL}: ${problem}` }
      : unmapped.length > 0
        ? {
            kind: "unmappedItems",
            detail: `${LABEL}: ${unmapped.length} items not understood, first: ${unmapped[0] ?? ""}`
          }
        : undefined;
  return failure === undefined
    ? { outcome: "complete", sourceId: id, at: toIso(nowMs), warnings }
    : incomplete(id, nowMs, failure, warnings);
}

export const dhnNavareaXvi: SourceAdapter = { descriptor: DHN_NAVAREA_XVI, read };
