import { warningKey, type WarningKey } from "../foundation/key";
import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningObservation
} from "../foundation/model";
import { MINUTE_MS, parseIso, toIso } from "../foundation/time";
import { locateText, readTextEnd } from "../text/warning-text";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText } from "./bounded-fetch";
import {
  cancelsOf,
  IDENTIFIER,
  keyOf,
  NAVAREAS,
  navareaOf,
  readBulletin,
  words,
  type Bulletin,
  type Navarea
} from "./ccg-text";
import { elements, htmlText, slices } from "./html";

export { headingOf, readBulletin, type Bulletin } from "./ccg-text";

/**
 * The Canadian Coast Guard's NAVAREA XVII and XVIII warnings in force, from the search page of
 * its Navigational Warnings information system (NIS), read on 2026-12-12; `fixtures/ccg-navarea/`
 * holds that read. The page has no JSON form: each page is HTML of about 1.1 MB, 0.93 MB of
 * it the search form's option lists. Its CSV export is a POST behind a reCAPTCHA, so it is not
 * read.
 *
 * The list holds one in-force bulletin per NAVAREA (`NAVAREA XVII WARNINGS IN FORCE AT 111130
 * UTC Dec 26:` then `2026 SERIES: 84, 88, ...`), and the bulletin lists itself. A read is
 * complete only when every page states the same total, the rows read are that total, each
 * once, each NAVAREA has one bulletin that reads, and the warnings read are the bulletins'
 * numbers (`completeness`). On 2026-12-12 the 69 rows were exactly the 25 + 44 numbers.
 */
export const CCG_NAVAREA: SourceDescriptor = {
  id: "ccg-navarea",
  name: "Canadian Coast Guard NAVAREA XVII and XVIII",
  area: "Canadian Arctic: NAVAREA XVII and XVIII warnings in force, English text",
  serviceArea: [-180, 50, -30, 90],
  attribution: "Canadian Coast Guard",
  licence:
    "Government of Canada terms and conditions: non-commercial reproduction with the title, the author and the address of the original; commercial redistribution needs written permission",
  licenceUrl: "https://www.canada.ca/en/transparency/terms.html",
  region: "arctic",
  defaultIntervalMs: 60 * MINUTE_MS
};

const BASE = "https://nis.ccg-gcc.gc.ca/public/rest/messages/en";
/** The most the page's own "Number of messages per page" offers. */
export const PER_PAGE = 40;
/** A list longer than this reads as incomplete. The read of 2026-12-12 had 69. */
const MAX_TOTAL = 400;

export const navareaPageUrl = (page: number): string =>
  `${BASE}/search-navareas?page=${page}&maxHits=${PER_PAGE}`;
export const messageUrl = (id: string): string => `${BASE}/message/${id}`;

interface ListedWarning {
  readonly observation: WarningObservation;
  readonly navarea: Navarea;
  readonly messageId: string;
  readonly issuedMs?: number;
  readonly bulletin?: Bulletin;
  /** Why the row is not read whole, when it is not: a bulletin that does not read. */
  readonly unread?: string;
}

const MESSAGE_LINK = /href="\/public\/rest\/messages\/en\/message\/(\d{1,12})"/;
const ISSUED = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC$/;

/**
 * `html` without each `<div` and what follows it up to the first `</div>`, as
 * `/<div[\s>][\s\S]*?<\/div>/g` would remove, read forward once: a `<div` with no `</div>`
 * after it ends the search, since no later one has one either.
 */
export function withoutDivs(html: string): string {
  let out = "";
  let from = 0;
  for (let at = html.indexOf("<div", from); at >= 0; at = html.indexOf("<div", at + 4)) {
    if (!/[\s>]/.test(html.charAt(at + 4))) {
      continue;
    }
    const close = html.indexOf("</div>", at + 5);
    if (close < 0) {
      break;
    }
    out += html.slice(from, at);
    from = close + "</div>".length;
    at = from - 4;
  }
  return out + html.slice(from);
}

/**
 * The warning's text: the description's paragraphs, then the aids the page lists after them
 * (`Aids: Day beacon 10M south of Outpost Island`), which name what `BEACON PERMANENTLY
 * REMOVED` of `NAVAREA XVIII 114/2026` is about. The `Cancels` line is the page's, not the text.
 * A cell without paragraphs is read whole.
 */
function textOf(description: string): string {
  const paragraphs = elements(description, "p");
  const last = paragraphs[paragraphs.length - 1];
  if (last === undefined) {
    return htmlText(withoutDivs(description));
  }
  const text = htmlText(paragraphs.map((p) => `<p>${p.inner}</p>`).join(""));
  const after = words(htmlText(withoutDivs(description.slice(last.end)))).replace(/ ,/g, ",");
  return after === "" ? text : `${text}\n${after}`;
}

/**
 * Why a warning is unlocated, with the positions the page lists beside it: the page does not
 * say whether they are points, a line or the corners of an area, so they are not drawn.
 */
function unlocatedReason(reason: string | undefined, first: string): string | undefined {
  if (reason === undefined) {
    return undefined;
  }
  const listed = elements(first, "div")
    .map((d) => words(htmlText(d.inner)))
    .filter((p) => p !== "");
  const named = listed[0];
  return named === undefined
    ? reason
    : `${reason}; the page lists ${listed.length === 1 ? "a position" : `${listed.length} positions`} (${named}${listed.length > 1 ? ", ..." : ""}) without its shape`;
}

interface RowIdentity {
  readonly messageId: string;
  readonly identifier: string;
  readonly navarea: Navarea;
  readonly number: number;
  readonly year: number;
  readonly key: WarningKey;
}

/** `NAVAREA XVII 155/2026` as its NAVAREA, number, year and key. */
function identifierOf(
  identifier: string
): Pick<RowIdentity, "navarea" | "number" | "year" | "key"> | undefined {
  const m = IDENTIFIER.exec(identifier);
  if (m === null) {
    return undefined;
  }
  const [, area = "", number = "", year = ""] = m;
  const navarea = navareaOf(area);
  const key = keyOf(area, number, year);
  return navarea === undefined || key === undefined
    ? undefined
    : { navarea, number: Number(number), year: Number(year), key };
}

/** The message's link and identifier from the row's first cell. */
function identityOf(first: string): RowIdentity | string {
  const messageId = MESSAGE_LINK.exec(first)?.[1];
  const anchor = elements(first, "a")[0]?.inner ?? "";
  const identifier = words(htmlText(anchor).split("\n")[0] ?? "");
  const id = identifierOf(identifier);
  return messageId === undefined || id === undefined
    ? `"${identifier.slice(0, 60)}" is not a NAVAREA XVII or XVIII warning`
    : { messageId, identifier, ...id };
}

/** `2026-12-11 11:30 UTC`. */
function issuedOf(cell: string): number | undefined {
  const at = ISSUED.exec(words(htmlText(cell)));
  return at === null ? undefined : parseIso(`${at[1] ?? ""}T${at[2] ?? ""}:00Z`);
}

/** `{ [name]: value }`, or nothing when there is no value. */
function present<K extends string>(name: K, value: string | undefined): { [P in K]?: string } {
  return (value === undefined || value === "" ? {} : { [name]: value }) as { [P in K]?: string };
}

interface RowCells {
  readonly first: string;
  readonly date: string;
  readonly title: string;
  readonly areas: string;
  readonly description: string;
}

function observationOf(
  id: RowIdentity,
  cells: RowCells,
  text: string,
  serviceArea: SourceDescriptor["serviceArea"],
  nowMs: number
): WarningObservation {
  const issuedMs = issuedOf(cells.date);
  const authority = `NAVAREA ${id.navarea}`;
  const end = readTextEnd(text, { ...id, authority }, issuedMs, nowMs);
  const location = locateText(text, "en", serviceArea);
  return {
    key: id.key,
    authority,
    identifier: id.identifier,
    kind: "navarea",
    ...present("hazard", words(htmlText(cells.title))),
    text: { en: text },
    ...present("issued", issuedMs === undefined ? undefined : toIso(issuedMs)),
    ...present("validUntil", end.validUntil),
    cancels: cancelsOf(text, cells.description, id.key),
    geometry: location.geometry,
    ...present("unlocatedReason", unlocatedReason(location.unlocatedReason, cells.first)),
    ...present("area", words(htmlText(cells.areas))),
    link: messageUrl(id.messageId)
  };
}

/**
 * One row of the "Details" view: the identifier and the link to the message, the issue time,
 * the title, the areas, the charts and the description with its `Cancels` line.
 */
export function readRow(
  row: string,
  serviceArea: SourceDescriptor["serviceArea"],
  nowMs: number
): ListedWarning | string {
  const all = elements(row, "td").map((c) => c.inner);
  const [first = "", date = "", title = "", areas = "", , description = ""] = all;
  if (all.length !== 6) {
    return `a row of ${all.length} cells`;
  }
  const id = identityOf(first);
  if (typeof id === "string") {
    return id;
  }
  const text = textOf(description);
  const bulletin = readBulletin(text);
  if (text === "") {
    return `${id.identifier}: the warning has no text`;
  }
  const cells = { first, date, title, areas, description };
  const observation = observationOf(id, cells, text, serviceArea, nowMs);
  const issuedMs = issuedOf(date);
  return {
    observation,
    navarea: id.navarea,
    messageId: id.messageId,
    ...(issuedMs === undefined ? {} : { issuedMs }),
    // A bulletin that does not read is still a warning in force, with its text: it is read,
    // and the read is incomplete.
    ...(typeof bulletin === "string" ? { unread: `${id.identifier}: ${bulletin}` } : {}),
    ...(bulletin === undefined || typeof bulletin === "string" ? {} : { bulletin })
  };
}

const SHOWING = /Showing results (\d[\d,]*) to (\d[\d,]*), from (\d[\d,]*) total results\./g;

interface Page {
  readonly first: number;
  readonly last: number;
  readonly total: number;
  readonly rows: readonly string[];
  /** Why the page is not the part of the list it should be; its rows are still read. */
  readonly problem?: string;
}

const count = (written: string): number => Number(written.replace(/,/g, ""));

/**
 * The page's result count and the rows of its "Details" view, or why they do not read. Every
 * "Showing results" line of the page must say the same, and the view must hold as many rows.
 */
export function readPage(html: string): Page | string {
  const stated = new Set([...html.matchAll(SHOWING)].map((m) => m.slice(1, 4).join(" ")));
  const only = stated.size === 1 ? [...stated][0] : undefined;
  const view = html.indexOf('<details id="view-details">');
  const end = html.indexOf("</details>", view);
  const body = slices(view < 0 || end < 0 ? "" : html.slice(view, end), "<tbody>", "</tbody>")[0];
  const rows =
    body === undefined ? undefined : slices(body.inner, "<tr>", "</tr>").map((s) => s.inner);
  if (only === undefined) {
    const why =
      stated.size === 0 ? "the page states no result count" : "the page's result counts differ";
    // The rows of a view that reads are warnings all the same: they are read, and the read
    // stops here, incomplete.
    return rows === undefined ? why : { first: 0, last: 0, total: 0, rows, problem: why };
  }
  if (rows === undefined) {
    return "the page has no Details view";
  }
  const [first = 0, last = 0, total = 0] = only.split(" ").map(count);
  return rows.length === last - first + 1
    ? { first, last, total, rows }
    : {
        first,
        last,
        total,
        rows,
        problem: `the page says results ${first} to ${last} and holds ${rows.length}`
      };
}

function issuedSince(w: ListedWarning, bulletins: ReadonlyMap<Navarea, Bulletin>): boolean {
  const atMs = bulletins.get(w.navarea)?.atMs;
  return w.issuedMs !== undefined && atMs !== undefined && w.issuedMs > atMs;
}

/** One bulletin per NAVAREA, or why there is not. */
function bulletinsOf(listed: readonly ListedWarning[]): Map<Navarea, Bulletin> | string {
  const found = new Map<Navarea, Bulletin>();
  for (const navarea of NAVAREAS) {
    const of = listed.filter((w) => w.bulletin?.navarea === navarea && w.navarea === navarea);
    const only = of.length === 1 ? of[0]?.bulletin : undefined;
    if (only === undefined) {
      return `${of.length} in-force bulletins of NAVAREA ${navarea} were read, not 1`;
    }
    found.set(navarea, only);
  }
  return found;
}

/**
 * Why the warnings read are not the whole list in force, or `undefined` when they are (plan
 * §6.1). Each NAVAREA's in-force bulletin states its warnings, and every one of them is read,
 * or a warning read cancels it, as a bulletin's successor and a cancellation message can before
 * the next bulletin. Every warning read is in a bulletin, or was issued after it.
 */
export function completeness(listed: readonly ListedWarning[]): string | undefined {
  const bulletins = bulletinsOf(listed);
  if (typeof bulletins === "string") {
    return bulletins;
  }
  const read = new Set(listed.map((w) => w.observation.key));
  const cancelled = new Set(listed.flatMap((w) => w.observation.cancels));
  for (const bulletin of bulletins.values()) {
    for (const k of bulletin.inForce) {
      if (!read.has(k) && !cancelled.has(k)) {
        return `${k} is in force by the NAVAREA ${bulletin.navarea} bulletin and was not read`;
      }
    }
  }
  const inForce = new Set([...bulletins.values()].flatMap((b) => [...b.inForce]));
  const extra = listed.find((w) => !inForce.has(w.observation.key) && !issuedSince(w, bulletins));
  return extra === undefined
    ? undefined
    : `${extra.observation.identifier} is not in the in-force bulletin, which is newer`;
}

/** Why the rows of every page are not the list once each, or `undefined` when they are. */
function countCheck(listed: readonly ListedWarning[], total: number): string | undefined {
  const ids = new Set(listed.map((w) => w.messageId));
  const keys = new Set(listed.map((w) => w.observation.key));
  if (ids.size !== listed.length || keys.size !== listed.length) {
    return `a warning was listed twice; the list changed while read`;
  }
  return listed.length === total ? undefined : `${listed.length} of the ${total} listed were read`;
}

interface Gathered {
  readonly listed: ListedWarning[];
  readonly unmapped: string[];
  readonly failure?: ReadFailure;
}

/**
 * Page `page` of the list, or why it is not the page that follows the ones read: it starts at
 * the row after them, ends at its last place or the total, and states the total the first page
 * stated. Pages that each add up could otherwise skip a row between them.
 */
function pageAt(html: string, page: number, total: number | undefined): Page | string {
  const read = readPage(html);
  if (typeof read === "string" || read.problem !== undefined) {
    return read;
  }
  const problem =
    read.first !== (page - 1) * PER_PAGE + 1 ||
    read.last !== Math.min(page * PER_PAGE, read.total) ||
    (total !== undefined && read.total !== total)
      ? `it says results ${read.first} to ${read.last} of ${read.total}; the list changed while read`
      : read.total > MAX_TOTAL
        ? `it lists ${read.total}, more than ${MAX_TOTAL}`
        : undefined;
  return problem === undefined ? read : { ...read, problem };
}

async function gather(ctx: ReadContext, nowMs: number): Promise<Gathered> {
  const listed: ListedWarning[] = [];
  const unmapped: string[] = [];
  let total: number | undefined;
  for (let page = 1; total === undefined || (page - 1) * PER_PAGE < total; page += 1) {
    const label = `the NAVAREA list page ${page}`;
    const fetched = await fetchText(navareaPageUrl(page), ctx, label);
    if (!fetched.ok) {
      return { listed, unmapped, failure: fetched.failure };
    }
    const read = pageAt(fetched.body, page, total);
    if (typeof read === "string") {
      return {
        listed,
        unmapped,
        failure: { kind: "completenessMarker", detail: `${label}: ${read}` }
      };
    }
    total = read.total;
    for (const row of read.rows) {
      const mapped = readRow(row, CCG_NAVAREA.serviceArea, nowMs);
      if (typeof mapped === "string") {
        unmapped.push(mapped);
        continue;
      }
      listed.push(mapped);
      if (mapped.unread !== undefined) {
        unmapped.push(mapped.unread);
      }
    }
    if (read.problem !== undefined) {
      return {
        listed,
        unmapped,
        failure: { kind: "completenessMarker", detail: `${label}: ${read.problem}` }
      };
    }
  }
  // A row not understood is the failure to name: the counts it upsets follow from it.
  const marker =
    unmapped.length > 0 ? undefined : (countCheck(listed, total) ?? completeness(listed));
  return marker === undefined
    ? { listed, unmapped }
    : {
        listed,
        unmapped,
        failure: { kind: "completenessMarker", detail: `the NAVAREA list: ${marker}` }
      };
}

function unmappedFailure(unmapped: readonly string[]): ReadFailure | undefined {
  return unmapped.length === 0
    ? undefined
    : {
        kind: "unmappedItems",
        detail: `the NAVAREA list: ${unmapped.length} items not understood, first: ${unmapped[0] ?? ""}`
      };
}

async function read(ctx: ReadContext): Promise<SourceRead> {
  const nowMs = ctx.now();
  const { listed, unmapped, failure } = await gather(ctx, nowMs);
  const warnings = listed.map((w) => w.observation);
  const failed = failure ?? unmappedFailure(unmapped);
  return failed === undefined
    ? { outcome: "complete", sourceId: CCG_NAVAREA.id, at: toIso(nowMs), warnings }
    : incomplete(CCG_NAVAREA.id, nowMs, failed, warnings);
}

export const ccgNavarea: SourceAdapter = { descriptor: CCG_NAVAREA, read };
