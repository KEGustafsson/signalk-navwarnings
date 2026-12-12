import { warningKey, type WarningKey } from "../foundation/key";
import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningObservation
} from "../foundation/model";
import { MINUTE_MS, parseIso, toIso } from "../foundation/time";
import { dateTimeGroupIn, readDateTimeGroups } from "../text/dtg";
import { plainText } from "../text/plain";
import { locateText, readTextEnd } from "../text/warning-text";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText } from "./bounded-fetch";
import { elements, htmlText, slices } from "./html";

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

const NAVAREAS = ["XVII", "XVIII"] as const;
type Navarea = (typeof NAVAREAS)[number];

interface ListedWarning {
  readonly observation: WarningObservation;
  readonly navarea: Navarea;
  readonly messageId: string;
  readonly issuedMs?: number;
  readonly bulletin?: Bulletin;
}

/** An in-force bulletin: the warnings of one NAVAREA in force at a time (plan §6.1). */
export interface Bulletin {
  readonly navarea: Navarea;
  readonly atMs: number;
  readonly inForce: ReadonlySet<WarningKey>;
}

const words = (text: string): string => text.replace(/\s+/g, " ").trim();

const navareaOf = (written: string): Navarea | undefined => NAVAREAS.find((n) => n === written);

function keyOf(navarea: string, number: string, year: string): WarningKey | undefined {
  const y = year.length === 2 ? 2000 + Number(year) : Number(year);
  return warningKey({ authority: `NAVAREA ${navarea}`, number: Number(number), year: y });
}

// `NAVAREA XVII 155/2026`, `NAVAREA XVIII 91/26`. XVIII before XVII, so the longer is tried first.
const CITED = String.raw`NAVAREA\s+(XVIII|XVII)\s+(\d{1,4})\/(\d{4}|\d{2})(?!\d)`;
const IDENTIFIER = new RegExp(`^${CITED}$`);
// `CANCEL NAVAREA XVII 152/2026`, `CANCELS NAVAREA XVIII 91/26 AND NAVAREA XVIII 92/26`.
const CANCELS = new RegExp(String.raw`\bCANCELS?\s+((?:${CITED}(?:\s*(?:,|AND|&)\s*)?)+)`, "g");

function citedKeys(text: string): WarningKey[] {
  const keys: WarningKey[] = [];
  for (const m of text.matchAll(new RegExp(CITED, "g"))) {
    const k = keyOf(m[1] ?? "", m[2] ?? "", m[3] ?? "");
    if (k !== undefined) {
      keys.push(k);
    }
  }
  return keys;
}

/**
 * The warnings a message cancels: those its text names after `CANCEL` and those the page's
 * `Cancels` line names. Both are read since they differ: on 2026-12-12 `NAVAREA XVIII 93/2026`
 * says `CANCELS NAVAREA XVIII 91/26 AND NAVAREA XVIII 92/26` and its `Cancels` line names 92 only.
 */
function cancelsOf(text: string, description: string, own: WarningKey): WarningKey[] {
  const keys = new Set<WarningKey>();
  for (const m of plainText(text).matchAll(CANCELS)) {
    citedKeys(m[1] ?? "").forEach((k) => keys.add(k));
  }
  for (const div of elements(description, "div")) {
    const line = words(htmlText(div.inner));
    if (line.startsWith("Cancels ")) {
      citedKeys(line).forEach((k) => keys.add(k));
    }
  }
  keys.delete(own);
  return [...keys];
}

const BULLETIN_HEAD = /NAVAREA (XVIII|XVII) WARNINGS IN FORCE AT ([^:\n]*):\n([\s\S]*?)\nNOTES:/;
const SERIES = /^(\d{4}) SERIES: (\d{1,4}(?:, \d{1,4})*)\.$/;

/**
 * The bulletin a text is, `undefined` when it is none, or why it does not read. Every line from
 * the heading to `NOTES:` is `<year> SERIES: n, n, n.`, and the time is a date-time group with
 * its year: a bulletin read in part would make a complete read withdraw what it left out.
 */
function bulletinHead(plain: string): { navarea: Navarea; atMs: number; body: string } | undefined {
  const m = BULLETIN_HEAD.exec(plain);
  const navarea = navareaOf(m?.[1] ?? "");
  const group = readDateTimeGroups(m?.[2] ?? "")[0];
  const atMs = group?.year === undefined ? undefined : dateTimeGroupIn(group, group.year);
  return navarea === undefined || atMs === undefined
    ? undefined
    : { navarea, atMs, body: m?.[3] ?? "" };
}

function seriesKeys(navarea: Navarea, body: string): Set<WarningKey> | string {
  const inForce = new Set<WarningKey>();
  for (const line of body.split("\n")) {
    const s = SERIES.exec(line.trim());
    if (s === null) {
      return `NAVAREA ${navarea} in-force bulletin: "${line.trim()}" is not a series line`;
    }
    for (const n of (s[2] ?? "").split(", ")) {
      const k = keyOf(navarea, n, s[1] ?? "");
      if (k === undefined) {
        return `NAVAREA ${navarea} in-force bulletin: ${n}/${s[1] ?? ""} is not a warning number`;
      }
      inForce.add(k);
    }
  }
  return inForce;
}

/**
 * The bulletin a text is, `undefined` when it is none, or why it does not read. Every line from
 * the heading to `NOTES:` is `<year> SERIES: n, n, n.`, and the time is a date-time group with
 * its year: a bulletin read in part would make a complete read withdraw what it left out.
 */
export function readBulletin(text: string): Bulletin | string | undefined {
  const plain = plainText(text);
  if (!plain.includes("WARNINGS IN FORCE AT")) {
    return undefined;
  }
  const head = bulletinHead(plain);
  if (head === undefined) {
    return "an in-force bulletin's heading does not read";
  }
  const inForce = seriesKeys(head.navarea, head.body);
  if (typeof inForce === "string") {
    return inForce;
  }
  return inForce.size > 0
    ? { navarea: head.navarea, atMs: head.atMs, inForce }
    : "an in-force bulletin lists no warning";
}

const MESSAGE_LINK = /href="\/public\/rest\/messages\/en\/message\/(\d{1,12})"/;
const ISSUED = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC$/;

const withoutDivs = (html: string): string => html.replace(/<div[\s>][\s\S]*?<\/div>/g, "");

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
  if (text === "" || typeof bulletin === "string") {
    return `${id.identifier}: ${bulletin ?? "the warning has no text"}`;
  }
  const cells = { first, date, title, areas, description };
  const observation = observationOf(id, cells, text, serviceArea, nowMs);
  const issuedMs = issuedOf(date);
  return {
    observation,
    navarea: id.navarea,
    messageId: id.messageId,
    ...(issuedMs === undefined ? {} : { issuedMs }),
    ...(bulletin === undefined ? {} : { bulletin })
  };
}

const SHOWING = /Showing results (\d[\d,]*) to (\d[\d,]*), from (\d[\d,]*) total results\./g;

interface Page {
  readonly first: number;
  readonly last: number;
  readonly total: number;
  readonly rows: readonly string[];
}

const count = (written: string): number => Number(written.replace(/,/g, ""));

/**
 * The page's result count and the rows of its "Details" view, or why they do not read. Every
 * "Showing results" line of the page must say the same, and the view must hold as many rows.
 */
export function readPage(html: string): Page | string {
  const stated = new Set([...html.matchAll(SHOWING)].map((m) => m.slice(1, 4).join(" ")));
  const only = stated.size === 1 ? [...stated][0] : undefined;
  if (only === undefined) {
    return stated.size === 0
      ? "the page states no result count"
      : "the page's result counts differ";
  }
  const [first = 0, last = 0, total = 0] = only.split(" ").map(count);
  const view = html.indexOf('<details id="view-details">');
  const end = html.indexOf("</details>", view);
  const body = slices(view < 0 || end < 0 ? "" : html.slice(view, end), "<tbody>", "</tbody>")[0];
  if (body === undefined) {
    return "the page has no Details view";
  }
  const rows = slices(body.inner, "<tr>", "</tr>").map((s) => s.inner);
  if (rows.length !== last - first + 1) {
    return `the page says results ${first} to ${last} and holds ${rows.length}`;
  }
  return { first, last, total, rows };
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
 * the row after them and states the total the first page stated.
 */
function pageAt(html: string, page: number, total: number | undefined): Page | string {
  const read = readPage(html);
  if (typeof read === "string") {
    return read;
  }
  if (read.first !== (page - 1) * PER_PAGE + 1 || (total !== undefined && read.total !== total)) {
    return `it says results ${read.first} to ${read.last} of ${read.total}; the list changed while read`;
  }
  return read.total > MAX_TOTAL ? `it lists ${read.total}, more than ${MAX_TOTAL}` : read;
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
      } else {
        listed.push(mapped);
      }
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
