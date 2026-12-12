import { warningKey } from "../foundation/key";
import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningObservation
} from "../foundation/model";
import { HOUR_MS, MINUTE_MS, toIso } from "../foundation/time";
import type { NavWarnIdentifier } from "../text/identifier";
import { locateText, readTextEnd, type TextLocation } from "../text/warning-text";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText } from "./bounded-fetch";
import { decodeHtml, slices } from "./html";

/**
 * Peru's NAVAREA XVI warnings (plan §2.2), from the page of the Dirección de Hidrografía y
 * Navegación. The page holds the last twelve "MESSAGE IN FORCE" bulletins, two a day at
 * 0500 and 1700 UTC on 2026-12-12. Each is a NAVTEX-style message, `ZCZC` to `NNNN`, that
 * names the year and the numbers in force (`IN FORCE:2026`, `SERIE:108 110`) and then
 * gives the text of each of those warnings under its heading, `NAVAREA XVI 110/26`. The
 * newest bulletin is the list in force. Markup as read on 2026-12-12;
 * `fixtures/dhn-navarea-xvi/` holds that read. The site states no terms of use.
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

/**
 * The text of a message as a browser shows it: a `<br />` and the line break written after
 * it are one line break; other tags are dropped.
 */
function linesOf(html: string): string[] {
  return decodeHtml(html.replace(/<br\s*\/?>[ \t]*(?:\r\n?|\n)?/gi, "\n").replace(/<[^>]*>/g, ""))
    .replace(/\r\n?/g, "\n")
    .split("\n");
}

/** Every entry of the page's accordion, each title with its message, or why they do not pair. */
function entriesOf(html: string): Entry[] | string {
  const titles = slices(html, '<div class="accordion-title">', "</div>");
  const contents = slices(html, '<div class="accordion-content">', "</div>");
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

/** What the newest bulletin says is in force: the year, the numbers, and the warnings. */
interface InForce {
  readonly year: number;
  readonly numbers: readonly number[];
  readonly warnings: readonly Listed[];
}

/**
 * The bulletin's message, `ZCZC` to `NNNN`: its number, the year and numbers in force,
 * then only blank lines and warnings, each from its heading to the next heading or `NNNN`.
 */
function inForce(bulletin: Dated): InForce | string {
  const { lines } = bulletin;
  const read = fields(lines);
  if (typeof read === "string") {
    return read;
  }
  const { nro, year, serie } = read;
  const end = lines.findIndex((line) => line.trim() === "NNNN");
  if (!lines.some((line) => line.trim() === "ZCZC") || end < serie.at) {
    return "the newest bulletin is not a whole message from ZCZC to NNNN";
  }
  if (nro.value !== String(bulletin.number) || !/^\d{4}$/.test(year.value)) {
    return `the newest bulletin's NRO "${nro.value}" or IN FORCE "${year.value}" does not read`;
  }
  if (!/^\d{1,4}(?:\s+\d{1,4})*$/.test(serie.value)) {
    return `the newest bulletin's SERIE "${serie.value}" is not a list of numbers`;
  }
  const warnings = listed(lines.slice(serie.at + 1, end));
  return typeof warnings === "string"
    ? warnings
    : {
        year: Number(year.value),
        numbers: serie.value.split(/\s+/).map(Number),
        warnings
      };
}

/** The warnings of a bulletin's body: blank lines, then each heading and its lines. */
function listed(body: readonly string[]): Listed[] | string {
  const warnings: { number: number; yy: string; lines: string[] }[] = [];
  for (const line of body) {
    const heading = HEADING.exec(line.trim());
    const current = warnings[warnings.length - 1];
    if (heading !== null) {
      warnings.push({ number: Number(heading[1]), yy: heading[2] ?? "", lines: [line.trim()] });
    } else if (current !== undefined) {
      current.lines.push(line);
    } else if (line.trim() !== "") {
      return `the newest bulletin holds "${line.trim().slice(0, 60)}" before its first warning`;
    }
  }
  return warnings.map((w) => ({ number: w.number, yy: w.yy, text: w.lines.join("\n").trim() }));
}

/**
 * Why the bulletin is not the whole list in force, or `undefined` when it is: its
 * warnings are of the year in force and are the numbers it names, each once.
 */
function mismatch(list: InForce): string | undefined {
  const yy = String(list.year % 100).padStart(2, "0");
  const other = list.warnings.find((w) => w.yy !== yy);
  if (other !== undefined) {
    return `NAVAREA XVI ${other.number}/${other.yy} is not of the year in force, ${list.year}`;
  }
  const named = [...new Set(list.numbers)].sort((a, b) => a - b);
  const given = list.warnings.map((w) => w.number).sort((a, b) => a - b);
  if (named.length !== list.numbers.length || new Set(given).size !== given.length) {
    return "the newest bulletin names or gives a warning twice";
  }
  if (named.length === 0 || named.join(" ") !== given.join(" ")) {
    return `the newest bulletin names ${named.join(" ")} in force and gives ${given.join(" ")}`;
  }
  return undefined;
}

/** A position in degrees, minutes and seconds, `12-02-55.0S`, as NAVAREA XVI writes them. */
const DMS = /(?<![\d-])\d{1,3}-\d{2}-\d{2}(?:[.,]\d+)?\s?[NSEW](?![A-Z])/gi;

/**
 * The shapes in the text (plan §5). The parser reads degrees and decimal minutes, and on
 * 2026-12-12 every position of NAVAREA XVI was in degrees, minutes and seconds. Those are
 * named in the reason, and a shape whose span touches one is not used, so a part of one
 * is never put on the chart as a position of its own (invariant 4).
 */
function locate(text: string): TextLocation {
  const location = locateText(text, "en", DHN_NAVAREA_XVI.serviceArea);
  const dms = [...text.matchAll(DMS)];
  const first = dms[0];
  if (first === undefined) {
    return location;
  }
  const touches = (start: number, end: number): boolean =>
    dms.some((m) => m.index < end && start < m.index + m[0].length);
  const geometry = location.geometry.filter(
    (g) => g.provenance !== "parsed" || !touches(g.span.start, g.span.end)
  );
  const what =
    geometry.length > 0
      ? "part of the text was not read as a position"
      : "no position could be read from the text";
  const more = dms.length > 1 ? `, and ${dms.length - 1} more` : "";
  return {
    geometry,
    unlocatedReason: `${what}: "${first[0]}" is in degrees, minutes and seconds, which are not read${more}`
  };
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
 * One warning of the bulletin as an observation, or the reason it cannot be one. The
 * bulletin gives no issue time; `nowMs`, the time of the read, places an end time
 * without a year.
 */
export function mapListed(
  warning: Listed,
  year: number,
  nowMs: number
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
  const location = locate(warning.text);
  const end = readTextEnd(warning.text, id, undefined, nowMs);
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

/** The newest bulletin's list, or why the page gives none that can be trusted whole. */
function currentList(html: string, nowMs: number): { list?: InForce; problem?: string } {
  if (!html.trimEnd().toLowerCase().endsWith("</html>")) {
    return { problem: "the page does not end" };
  }
  const entries = entriesOf(html);
  const newest = typeof entries === "string" ? entries : newestOf(entries);
  if (typeof newest === "string") {
    return { problem: newest };
  }
  const list = inForce(newest);
  if (typeof list === "string") {
    return { problem: list };
  }
  if (nowMs - newest.dateMs > MAX_BULLETIN_AGE_MS) {
    return {
      list,
      problem: `the newest bulletin, ${newest.title.replace(" MESSAGE IN FORCE", "")} of ${toIso(newest.dateMs)}, is over 36 h old`
    };
  }
  const wrong = mismatch(list);
  return wrong === undefined ? { list } : { list, problem: wrong };
}

async function read(ctx: ReadContext): Promise<SourceRead> {
  const id = DHN_NAVAREA_XVI.id;
  const fetched = await fetchText(DHN_PAGE, ctx, LABEL);
  if (!fetched.ok) {
    return incomplete(id, ctx.now(), fetched.failure);
  }
  const nowMs = ctx.now();
  const { list, problem } = currentList(fetched.body, nowMs);
  const warnings: WarningObservation[] = [];
  const unmapped: string[] = [];
  for (const w of list?.warnings ?? []) {
    const mapped = mapListed(w, list?.year ?? 0, nowMs);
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
