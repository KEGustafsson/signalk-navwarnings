import { warningKey, type WarningKey } from "../foundation/key";
import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningKind,
  WarningObservation
} from "../foundation/model";
import { HOUR_MS, MINUTE_MS, toIso } from "../foundation/time";
import { dateTimeGroupIn, dateTimeGroupMs, readDateTimeGroups } from "../text/dtg";
import { cancelsNow, type NavWarnIdentifier } from "../text/identifier";
import { locateText, readTextEnd } from "../text/warning-text";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText } from "./bounded-fetch";
import { pageTooOld } from "./page-age";
import { decodeHtml, elements, type Slice } from "./html";

/**
 * The UK Hydrographic Office's page of radio navigational warnings in force (plan §2.14):
 * NAVAREA I warnings and UK coastal warnings (WZ), one table, newest first. Markup as read on
 * 2026-12-12; `fixtures/ukho-rnw/` holds that read. The "NAVAREA 1" and "UK Coastal" tabs filter
 * the one table in the browser; the page has no other view and no download.
 */
export const UKHO_PAGE = "https://msi.admiralty.co.uk/RadioNavigationalWarnings";

export const UKHO_RNW: SourceDescriptor = {
  id: "ukho-rnw",
  name: "UKHO radio navigational warnings",
  area: "NAVAREA I (North-East Atlantic, North Sea and Baltic) and UK coastal waters (WZ)",
  serviceArea: [-36, 47, 33, 72],
  attribution: "UK Hydrographic Office",
  licence:
    "terms not stated by the service; its pages say © Crown copyright UK Hydrographic Office",
  licenceUrl: `${UKHO_PAGE}/About`,
  region: "north-sea",
  defaultIntervalMs: 30 * MINUTE_MS
};

/** `NAVAREA I 260/26`, `WZ 802/26`: groups authority, number, two-digit year. */
const REFERENCE = /^(NAVAREA I|WZ) (\d{1,4})\/(\d{2})$/;

/** Row class, the type heading of its details and the authority its reference names. */
const TYPES: Readonly<Record<string, { heading: string; authority: string; kind: WarningKind }>> = {
  N: { heading: "NAVAREA 1", authority: "NAVAREA I", kind: "navarea" },
  U: { heading: "UK Coastal", authority: "WZ", kind: "coastal" }
};

export interface UkhoReference {
  readonly authority: string;
  readonly number: number;
  readonly year: number;
  readonly key: WarningKey;
}

export function readReference(written: string): UkhoReference | undefined {
  const m = REFERENCE.exec(written);
  if (m === null) {
    return undefined;
  }
  const id = { authority: m[1] ?? "", number: Number(m[2]), year: 2000 + Number(m[3]) };
  const key = warningKey(id);
  return key === undefined ? undefined : { ...id, key };
}

function words(html: string): string {
  return decodeHtml(html).replace(/\s+/g, " ").trim();
}

/** The inner markup of `<tag id="id" ...>...</tag>` in `html`, found by plain search. */
function byId(html: string, tag: string, id: string): string | undefined {
  const at = html.indexOf(`<${tag} id="${id}"`);
  const open = at < 0 ? -1 : html.indexOf(">", at);
  const close = open < 0 ? -1 : html.indexOf(`</${tag}>`, open);
  return close < 0 ? undefined : html.slice(open + 1, close);
}

/** The opening tag of an element found by `elements`. */
function openTag(html: string, slice: Slice): string {
  return html.slice(slice.start, html.indexOf(">", slice.start) + 1);
}

/**
 * The page's own time: `were in force at: 111534 UTC Dec 26`, a date-time group with its
 * year, that must be a date in the calendar.
 */
export function inForceAtMs(html: string): number | undefined {
  const marker = "were in force at:";
  const at = html.indexOf(marker);
  const end = at < 0 ? -1 : html.indexOf("</p>", at);
  if (end < 0) {
    return undefined;
  }
  const stamp = html.slice(at + marker.length, end).trim();
  const group = /^\d{6} UTC [A-Za-z]{3} \d{2}$/.test(stamp)
    ? readDateTimeGroups(stamp.toUpperCase())[0]
    : undefined;
  return group?.year === undefined ? undefined : dateTimeGroupIn(group, group.year);
}

interface PageWarning {
  readonly index: number;
  readonly type: string;
  readonly reference: string;
  readonly dtg: string;
  readonly text: string;
}

/**
 * The text of a `<pre>`: the page indents it in its markup and writes the warning's own line
 * breaks as `&#xA;`. The indentation is dropped, the breaks kept, and the white space around
 * the whole text removed.
 */
function preText(inner: string): string {
  return decodeHtml(inner.trim()).replace(/\r\n?/g, "\n").trim();
}

/** Whether a row is written as the details row of some warning. */
function isDetails(body: string, row: Slice): boolean {
  return openTag(body, row).startsWith('<tr id="collapse_');
}

/**
 * One warning from its two rows: the summary row `<tr class="U">` with `Reference_<i>`, and the
 * details row `<tr id="collapse_<i>" class="accordion-collapse U collapse" ...>` with the type,
 * the reference again, the date-time group and the text. Rows that do not agree with each
 * other, or are not the `index`th pair, are the reason they cannot be read.
 */
function pairOf(
  body: string,
  summary: Slice,
  details: Slice | undefined,
  index: number
): PageWarning | string {
  const head = openTag(body, summary);
  const cls = /^<tr class="([UN])">$/.exec(head)?.[1];
  const reference = byId(summary.inner, "td", `Reference_${index}`);
  if (cls === undefined || reference === undefined) {
    return `row ${index} is not a warning's summary row`;
  }
  const ref = words(reference);
  const detailsHead = details === undefined ? "" : openTag(body, details);
  if (
    details === undefined ||
    !detailsHead.startsWith(`<tr id="collapse_${index}" class="accordion-collapse ${cls} collapse"`)
  ) {
    return `${ref} has no details row`;
  }
  const type = byId(details.inner, "h1", `Details_WarningType_${index}`);
  const again = byId(details.inner, "h2", `Details_Reference_${index}`);
  const dtg = byId(details.inner, "h3", `Details_DateTimeGroupRnwFormat_${index}`);
  const pre = byId(details.inner, "pre", `Details_Description_${index}`);
  if (type === undefined || again === undefined || dtg === undefined || pre === undefined) {
    return `the details of ${ref} could not be read`;
  }
  if (words(again) !== ref || words(type) !== TYPES[cls]?.heading) {
    return `the details of ${ref} name ${words(type)} ${words(again)}`;
  }
  return { index, type: cls, reference: ref, dtg: words(dtg), text: preText(pre) };
}

interface Table {
  readonly warnings: readonly PageWarning[];
  /** Rows and markup that are not a warning, each with its reason. */
  readonly unread: readonly string[];
  /** Why the table is not whole, when it is not. */
  readonly broken?: string;
}

/**
 * The warnings of the table's rows, and the rows that are not one. Each warning is a summary row
 * and the details row after it.
 */
function pairsOf(
  body: string,
  rows: readonly Slice[]
): { warnings: PageWarning[]; unread: string[] } {
  const warnings: PageWarning[] = [];
  const unread: string[] = [];
  // How many warnings the rows before this one were, read or not: the next one's number.
  let i = 0;
  for (let at = 0; at < rows.length;) {
    const summary = rows[at] ?? { start: 0, inner: "", end: 0 };
    // A row without a details row after it stands alone: it is one item not read, and the next
    // row starts the next warning, so an odd row never shifts the pairs after it.
    const after = rows[at + 1];
    const details = after !== undefined && isDetails(body, after) ? after : undefined;
    // Each pair is read by its own number, so a gap in the numbering makes each pair after it an
    // item not read, and their warnings are still reported.
    const own = /<td id="Id_(\d+)"/.exec(summary.inner)?.[1];
    const index = own === undefined ? i : Number(own);
    if (index !== i) {
      unread.push(`row ${i} is numbered ${index}`);
    }
    const pair = pairOf(body, summary, details, index);
    if (typeof pair === "string") {
      unread.push(pair);
    } else {
      warnings.push(pair);
    }
    // A lone row counts as a warning's when it has a number or is itself a details row.
    const counts = own !== undefined || details !== undefined || isDetails(body, summary);
    i += counts ? 1 : 0;
    at += details === undefined ? 1 : 2;
  }
  return { warnings, unread };
}

const TBODY = '<tbody class="scroll-content scroll-bar accordianTable" id="accordionAllwarning"';

/**
 * The table of warnings: pairs of rows numbered from 0, in a body that ends. A body that ends
 * in a page that does not still gives its warnings, with the reason the read is not whole: a
 * page cut off after its table has every row (plan §2.14).
 */
export function readTable(html: string): Table {
  const at = html.indexOf(TBODY);
  const open = at < 0 ? -1 : html.indexOf(">", at);
  const close = open < 0 ? -1 : html.indexOf("</tbody>", open);
  if (close < 0) {
    return { warnings: [], unread: [], broken: "the table of warnings is missing or does not end" };
  }
  // Only the first body is read: a second one, closed or not, would leave its rows out of the
  // read without a reason.
  if (html.indexOf(TBODY, close) >= 0) {
    return { warnings: [], unread: [], broken: "the table of warnings is not the only one" };
  }
  const pageEnds = html.indexOf("</table>", close) >= 0 && html.trimEnd().endsWith("</html>");
  const body = html.slice(open + 1, close);
  const rows = elements(body, "tr");
  const { warnings, unread } = pairsOf(body, rows);
  if (outsideRows(body, rows).trim() !== "") {
    unread.push("the table holds markup that is not a row");
  }
  return pageEnds
    ? { warnings, unread }
    : { warnings, unread, broken: "the page does not end after the table of warnings" };
}

/** `body` without its rows, which are in order and do not overlap. */
function outsideRows(body: string, rows: readonly Slice[]): string {
  let rest = "";
  let from = 0;
  for (const row of rows) {
    rest += body.slice(from, row.start);
    from = row.end;
  }
  return rest + body.slice(from);
}

/** `CANCEL WZ 689/26`, `CANCEL NAVAREA I 258/26`, `CANCEL WZ 600/26, 601/26 AND 602/26`. */
const CANCEL =
  /\bCANCEL\s+(WZ|NAVAREA\s+I)\s+((?:\d{1,4}\/\d{2}(?:\s*(?:,\s*AND\b|,|AND|&)\s*(?=\d))?)+)(?!\d)/g;

/** The warnings of the UKHO's own series that `text` cancels; never the warning itself. */
export function readUkhoCancels(text: string, own: WarningKey): WarningKey[] {
  const keys = new Set<WarningKey>();
  const upper = text.toUpperCase();
  for (const m of upper.matchAll(CANCEL)) {
    if (!cancelsNow(upper, m.index, m.index + m[0].length)) {
      continue;
    }
    const authority = (m[1] ?? "").replace(/\s+/g, " ");
    for (const n of (m[2] ?? "").matchAll(/(\d{1,4})\/(\d{2})/g)) {
      const key = readReference(`${authority} ${n[1] ?? ""}/${n[2] ?? ""}`)?.key;
      if (key !== undefined && key !== own) {
        keys.add(key);
      }
    }
  }
  return [...keys];
}

function issuedMs(dtg: string, ref: UkhoReference, anchorMs: number): number | undefined {
  const group = readDateTimeGroups(dtg.toUpperCase())[0];
  if (group === undefined) {
    return undefined;
  }
  return group.year === undefined
    ? (dateTimeGroupIn(group, ref.year) ?? dateTimeGroupMs(group, anchorMs, "before"))
    : dateTimeGroupIn(group, group.year);
}

/** One warning of the page as an observation, or the reason it cannot be one. */
export function mapWarning(w: PageWarning, anchorMs: number): WarningObservation | string {
  const ref = readReference(w.reference);
  const type = TYPES[w.type];
  if (ref === undefined || type === undefined || ref.authority !== type.authority) {
    return `"${w.reference}" is not a ${type?.heading ?? "UKHO"} reference`;
  }
  if (w.text === "") {
    return `${w.reference} has no text`;
  }
  const issued = issuedMs(w.dtg, ref, anchorMs);
  const id: NavWarnIdentifier = { ...ref };
  const end = readTextEnd(w.text, id, issued, anchorMs);
  const cancels = new Set<WarningKey>(end.cancels);
  for (const key of readUkhoCancels(w.text, ref.key)) {
    cancels.add(key);
  }
  const location = locateText(w.text, "en", UKHO_RNW.serviceArea);
  return {
    key: ref.key,
    authority: ref.authority,
    identifier: w.reference,
    kind: type.kind,
    text: { en: w.text },
    ...(issued === undefined ? {} : { issued: toIso(issued) }),
    ...(end.validUntil === undefined ? {} : { validUntil: end.validUntil }),
    cancels: [...cancels],
    geometry: location.geometry,
    ...(location.unlocatedReason === undefined
      ? {}
      : { unlocatedReason: location.unlocatedReason }),
    area: type.heading,
    link: UKHO_PAGE
  };
}

export interface Bulletin {
  readonly identifier: string;
  /** Keys of the warnings it lists in force. */
  readonly inForce: readonly WarningKey[];
}

/**
 * The NAVAREA I warnings in force by a bulletin's text: `NAVAREA I WARNINGS IN FORCE AT
 * 111000 UTC DEC 2026: 2026 SERIES: 61, 247, 248, 259, 260.`, one `<year> SERIES:` list per
 * year. `undefined` when the text is no bulletin, a list holds anything but numbers, or a list
 * has no `.` after it: its numbers cannot be known to be all there.
 */
export function readBulletin(text: string): WarningKey[] | undefined {
  const upper = text.toUpperCase();
  const at = upper.search(/NAVAREA I WARNINGS IN FORCE AT/);
  if (at < 0) {
    return undefined;
  }
  const keys: WarningKey[] = [];
  let lists = 0;
  // Each `<year> SERIES:` up to the first `.` after it, read forward once. A list with no `.`
  // after it may be cut short, so the bulletin does not read: a check of fewer numbers than it
  // lists could pass and let a complete read withdraw a warning it still names.
  const series = /\b(\d{4}) SERIES:/g;
  series.lastIndex = at;
  for (let m = series.exec(upper); m !== null; m = series.exec(upper)) {
    const from = m.index + m[0].length;
    const stop = upper.indexOf(".", from);
    if (stop < 0) {
      return undefined;
    }
    series.lastIndex = stop + 1;
    lists += 1;
    for (const item of upper.slice(from, stop).split(/,|\bAND\b/)) {
      const key = /^\s*\d{1,4}\s*$/.test(item)
        ? warningKey({ authority: "NAVAREA I", number: Number(item), year: Number(m[1]) })
        : undefined;
      if (key === undefined) {
        return undefined;
      }
      keys.push(key);
    }
  }
  return lists > 0 ? keys : undefined;
}

/** The newest NAVAREA I bulletin of the read: the one with the latest year, then number. */
function newestBulletin(warnings: readonly WarningObservation[]): WarningObservation | undefined {
  let newest: WarningObservation | undefined;
  let rank = -1;
  for (const w of warnings) {
    const ref = readReference(w.identifier);
    const text = w.text.en ?? "";
    if (ref?.authority === "NAVAREA I" && /NAVAREA I WARNINGS IN FORCE AT/.test(text)) {
      const r = ref.year * 10_000 + ref.number;
      if (r > rank) {
        rank = r;
        newest = w;
      }
    }
  }
  return newest;
}

/**
 * Why the NAVAREA I warnings of the read are not all those in force, or `undefined` (plan
 * §2.14): the newest NAVAREA I bulletin on the page lists the numbers in force, and each is on
 * the page or cancelled by a warning on it. The table is newest first and the oldest NAVAREA I
 * warning in force is its last row on 2026-12-12, so a table cut short loses it.
 */
export function navareaCheck(warnings: readonly WarningObservation[]): string | undefined {
  const bulletin = newestBulletin(warnings);
  if (bulletin === undefined) {
    return "no NAVAREA I in-force bulletin is on the page";
  }
  const inForce = readBulletin(bulletin.text.en ?? "");
  if (inForce === undefined) {
    return `the in-force list of ${bulletin.identifier} could not be read`;
  }
  const listed = new Set<WarningKey>(warnings.map((w) => w.key));
  for (const w of warnings) {
    for (const c of w.cancels) {
      listed.add(c);
    }
  }
  const missing = inForce.filter((k) => !listed.has(k));
  const first = missing[0];
  if (first === undefined) {
    return undefined;
  }
  const more = missing.length > 1 ? `, and ${missing.length - 1} more` : "";
  return `${first} is in force by ${bulletin.identifier} and not on the page${more}`;
}

/**
 * The first reason the read is not the whole list: the page's time or its table, then the
 * items not read, then the NAVAREA I bulletin, which a row not read would also fail.
 */
function failureOf(
  marker: string | undefined,
  unmapped: readonly string[],
  warnings: readonly WarningObservation[]
): ReadFailure | undefined {
  if (marker !== undefined) {
    return { kind: "completenessMarker", detail: `the UKHO page: ${marker}` };
  }
  if (unmapped.length > 0) {
    return {
      kind: "unmappedItems",
      detail: `the UKHO page: ${unmapped.length} items not understood, first: ${unmapped[0] ?? ""}`
    };
  }
  const navarea = navareaCheck(warnings);
  return navarea === undefined
    ? undefined
    : { kind: "completenessMarker", detail: `the UKHO page: ${navarea}` };
}

/**
 * The oldest "in force at" time a page read as complete may have. The time moves when the list
 * changes; NAVAREA I and the WZ series go no week without a change (plan §6.1).
 */
export const MAX_PAGE_AGE_MS = 7 * 24 * HOUR_MS;

/**
 * The page is the whole list in force when its "in force at" time reads, is no more than
 * `MAX_PAGE_AGE_MS` old, its table ends, every
 * row pair reads as a warning, no warning is listed twice, and the NAVAREA I bulletin's list
 * is on the page (`navareaCheck`). The WZ series has no bulletin on the page: its
 * completeness rests on the table (plan §2.14).
 */
async function read(ctx: ReadContext): Promise<SourceRead> {
  const fetched = await fetchText(UKHO_PAGE, ctx, "the UKHO page");
  if (!fetched.ok) {
    return incomplete(UKHO_RNW.id, ctx.now(), fetched.failure);
  }
  const nowMs = ctx.now();
  const stampMs = inForceAtMs(fetched.body);
  const table = readTable(fetched.body);
  const warnings: WarningObservation[] = [];
  const unmapped = [...table.unread];
  const seen = new Set<WarningKey>();
  for (const w of table.warnings) {
    const mapped = mapWarning(w, stampMs ?? nowMs);
    if (typeof mapped === "string") {
      unmapped.push(mapped);
    } else if (seen.has(mapped.key)) {
      unmapped.push(`${mapped.identifier} is listed twice`);
    } else {
      seen.add(mapped.key);
      warnings.push(mapped);
    }
  }
  const marker =
    stampMs === undefined
      ? "the page has no 'in force at' time that reads as a time"
      : (pageTooOld(stampMs, nowMs, MAX_PAGE_AGE_MS) ?? table.broken);
  const failure = failureOf(marker, unmapped, warnings);
  return failure === undefined
    ? { outcome: "complete", sourceId: UKHO_RNW.id, at: toIso(nowMs), warnings }
    : incomplete(UKHO_RNW.id, nowMs, failure, warnings);
}

export const ukhoRnw: SourceAdapter = { descriptor: UKHO_RNW, read };
