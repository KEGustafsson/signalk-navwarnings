import { warningKey, type WarningKey } from "../foundation/key";
import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningKind,
  WarningObservation
} from "../foundation/model";
import { HOUR_MS, MINUTE_MS, parseIso, toIso } from "../foundation/time";
import type { NavWarnIdentifier } from "../text/identifier";
import { locateText, readTextEnd } from "../text/warning-text";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText } from "./bounded-fetch";
import { pageTooOld } from "./page-age";
import { decodeHtml, elements, htmlText, slices, withoutTags, type Slice } from "./html";

/**
 * The Hydrographic Institute of the Republic of Croatia's page of radio navigational warnings
 * in force (plan §2.15): one table, each row a warning's number and year, category, region,
 * date and text. Markup as read on 2026-12-12; `fixtures/hhi-hr/` holds that read and a copy of
 * the page of 2026-06-18 from the Internet Archive. The page says its warnings "shall not be
 * considered as official information for the safety of navigation".
 */
export const HHI_PAGE = "https://www.hhi.hr/en/e-services/radio-navigational-warnings";

export const HHI_HR: SourceDescriptor = {
  id: "hhi-hr",
  name: "HHI radio navigational warnings (Croatia)",
  area: "Croatian waters of the Adriatic; the HHI says these web pages are not official information for the safety of navigation",
  serviceArea: [12, 39.5, 20, 46],
  attribution: "Hydrographic Institute of the Republic of Croatia (HHI)",
  licence: "terms not stated by the service",
  licenceUrl: HHI_PAGE,
  region: "mediterranean",
  defaultIntervalMs: 30 * MINUTE_MS
};

/** The authority of the keys: the HHI numbers its warnings in one series a year. */
const AUTHORITY = "HHI";

function words(html: string): string {
  return decodeHtml(html).replace(/\s+/g, " ").trim();
}

/**
 * `Radio Navigational Warnings in force 11. 12. 2026. 15:07 LT`: the heading of the table,
 * with the time the list was made in Croatian local time. It must be a date in the calendar
 * and a time of day. It is read as UTC, one or two hours later than it is, which counts for
 * nothing beside `MAX_PAGE_AGE_MS`.
 */
export function inForceMs(html: string): number | undefined {
  const headings = slices(html, '<h2 class="l-view__title">', "</h2>");
  const m = headings.length === 1 ? STAMP.exec((headings[0]?.inner ?? "").trim()) : null;
  if (m === null) {
    return undefined;
  }
  const [, d = "", mo = "", y = "", h = "", mi = ""] = m;
  return parseIso(`${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}T${h}:${mi}:00Z`);
}

const STAMP =
  /^<span class="t-medium">Radio Navigational Warnings in force<\/span> (\d{1,2})\. (\d{1,2})\. (\d{4})\. (\d{2}):(\d{2}) LT$/;

export interface PageWarning {
  readonly number: number;
  readonly year: number;
  readonly category: string;
  readonly region?: string;
  readonly location?: string;
  /** `11. 12. 2026.` as milliseconds: the start of that day, read as UTC. */
  readonly dateMs: number;
  readonly text: string;
}

const FIELDS = {
  number: /<h4 class="o-item-id">(\d{1,4})<\/h4>/,
  year: /<p class="o-item-yr">(\d{4})\.<\/p>/,
  category: /<span class="label">Category:<\/span>([^<]*)<\/div>/,
  region: /<span class="o-value__region">([^<]*)<\/span>/,
  location: /<span class="o-value__location">-?([^<]*)<\/span>/,
  date: /<span class="label">Date:<\/span>\s*(\d{1,2})\. (\d{1,2})\. (\d{4})\.\s*<\/div>/
};

/** The words of a field's first group, `""` when the row has no such field. */
function field(inner: string, name: keyof typeof FIELDS): string {
  return words(FIELDS[name].exec(inner)?.[1] ?? "");
}

/** `Date: 11. 12. 2026.` as the start of that day, read as UTC; it is only shown. */
function dateOf(inner: string): number | undefined {
  const m = FIELDS.date.exec(inner);
  if (m === null) {
    return undefined;
  }
  const [, day = "", month = "", year = ""] = m;
  return parseIso(`${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}T00:00:00Z`);
}

/** The text of the row's one `<main>`, as a reader sees it; `""` when there is not one. */
function textOf(inner: string): string {
  const main = slices(inner, '<main class="c-content__main">', "</main>");
  return main.length === 1 ? htmlText(main[0]?.inner ?? "") : "";
}

/** One row of the table as a warning, or the reason it is not one. */
export function readRow(inner: string, at: number): PageWarning | string {
  const number = field(inner, "number");
  const year = field(inner, "year");
  if (number === "" || year === "") {
    return `row ${at} has no number and year`;
  }
  const category = field(inner, "category");
  const dateMs = dateOf(inner);
  const text = textOf(inner);
  if (category === "" || dateMs === undefined || text === "") {
    return `${Number(number)}/${year} has no category, date or text that reads`;
  }
  const region = field(inner, "region");
  const location = field(inner, "location");
  return {
    number: Number(number),
    year: Number(year),
    category,
    ...(region === "" ? {} : { region }),
    ...(location === "" ? {} : { location }),
    dateMs,
    text
  };
}

interface Table {
  readonly warnings: readonly PageWarning[];
  /** Rows and markup that are not a warning, each with its reason. */
  readonly unread: readonly string[];
  /** Why the table is not whole, when it is not. */
  readonly broken?: string;
}

/** `body` without the stretches of `taken`, which are in order and do not overlap. */
function outside(body: string, taken: readonly Slice[]): string {
  let rest = "";
  let from = 0;
  for (const t of taken) {
    rest += body.slice(from, t.start);
    from = t.end;
  }
  return rest + body.slice(from);
}

/** The opening tag of the table of warnings. */
const TABLE = '<table class="c-table">';

/**
 * The table: one header row (`Issue`, `RNW`) and then rows of class `c-table__row`, in a page
 * that ends. Anything else in the table is unread. Only a table that is missing, does not end
 * or is not the only one gives no warnings; a changed header or a page that does not end after
 * the table still gives the warnings of its rows, with the reason the read is not whole.
 */
export function readTable(html: string): Table {
  const tables = slices(html, TABLE, "</table>");
  const table = tables[0];
  if (table === undefined) {
    return { warnings: [], unread: [], broken: "the table of warnings is missing or does not end" };
  }
  // `slices` takes only tables that close: a second opener, closed or not, or a table inside
  // the table, would leave rows out of the read without a reason.
  if (html.indexOf(TABLE, table.end) >= 0 || table.inner.includes("<table")) {
    return { warnings: [], unread: [], broken: "the table of warnings is not the only one" };
  }
  const rows = elements(table.inner, "tr");
  const openTag = (row: Slice): string =>
    table.inner.slice(row.start, table.inner.indexOf(">", row.start) + 1);
  const head = rows[0];
  const hasHead = head !== undefined && openTag(head) === '<tr class="c-table__header">';
  const headed = hasHead && words(withoutTags(head.inner, " ")) === "Issue RNW";
  const warnings: PageWarning[] = [];
  const unread: string[] = [];
  rows.slice(hasHead ? 1 : 0).forEach((row, i) => {
    const read =
      openTag(row) === '<tr class="c-table__row">'
        ? readRow(row.inner, i)
        : `row ${i} is not a warning row`;
    if (typeof read === "string") {
      unread.push(read);
    } else {
      warnings.push(read);
    }
  });
  if (outside(table.inner, rows).trim() !== "") {
    unread.push("the table holds markup that is not a row");
  }
  const broken = !headed
    ? "the table has no header row"
    : html.trimEnd().endsWith("</html>")
      ? undefined
      : "the page does not end after the table of warnings";
  return { warnings, unread, ...(broken === undefined ? {} : { broken }) };
}

function kindOf(category: string): WarningKind {
  if (category.startsWith("LOCAL")) {
    return "local";
  }
  if (category.startsWith("COASTAL")) {
    return "coastal";
  }
  return category.startsWith("NAVAREA") ? "navarea" : "other";
}

/** One warning of the page as an observation, or the reason it cannot be one. */
export function mapWarning(w: PageWarning, anchorMs: number): WarningObservation | string {
  const key = warningKey({ authority: AUTHORITY, number: w.number, year: w.year });
  const identifier = `${w.number}/${w.year}`;
  if (key === undefined) {
    return `${identifier} is not a warning number`;
  }
  const id: NavWarnIdentifier = { authority: AUTHORITY, number: w.number, year: w.year, key };
  const end = readTextEnd(w.text, id, w.dateMs, anchorMs);
  const location = locateText(w.text, "en", HHI_HR.serviceArea);
  return {
    key,
    authority: AUTHORITY,
    identifier,
    kind: kindOf(w.category),
    text: { en: w.text },
    issued: toIso(w.dateMs),
    ...(end.validUntil === undefined ? {} : { validUntil: end.validUntil }),
    cancels: end.cancels,
    geometry: location.geometry,
    ...(location.unlocatedReason === undefined
      ? {}
      : { unlocatedReason: location.unlocatedReason }),
    ...(w.region === undefined ? {} : { area: w.region }),
    ...(w.location === undefined ? {} : { locality: w.location }),
    link: HHI_PAGE
  };
}

/**
 * The warnings in force by a bulletin's text, `RADIONAVIGATIONAL WARNINGS IN FORCE 180700 UTC
 * JUN 26: 2026 SERIES: 091/26, 130/26.`, one `<year> SERIES:` list per year, each item a
 * number with or without that year's two digits. `undefined` when the text is no bulletin, a
 * list holds anything else, or a list has no `.` after it: its numbers cannot be known to be
 * all there.
 */
export function readBulletin(text: string): WarningKey[] | undefined {
  const upper = text.toUpperCase();
  const at = upper.search(/RADIONAVIGATIONAL WARNINGS IN FORCE/);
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
    const year = Number(m[1]);
    lists += 1;
    for (const item of upper.slice(from, stop).split(",")) {
      const n = /^\s*(\d{1,4})(?:\/(\d{2}))?\s*$/.exec(item);
      const sameYear = n?.[2] === undefined || Number(n[2]) === year % 100;
      const key =
        n === null || !sameYear
          ? undefined
          : warningKey({ authority: AUTHORITY, number: Number(n[1]), year });
      if (key === undefined) {
        return undefined;
      }
      keys.push(key);
    }
  }
  return lists > 0 ? keys : undefined;
}

/**
 * When the page holds an in-force bulletin, the newest one's warnings must all be on it (plan
 * §2.15). The HHI puts one on the page now and then (2026-06-18), not always (2026-12-12).
 */
export function bulletinCheck(warnings: readonly WarningObservation[]): string | undefined {
  let newest: WarningObservation | undefined;
  let rank = -1;
  for (const w of warnings) {
    const [number = "", year = ""] = w.identifier.split("/");
    const r = Number(year) * 10_000 + Number(number);
    if (/RADIONAVIGATIONAL WARNINGS IN FORCE/i.test(w.text.en ?? "") && r > rank) {
      newest = w;
      rank = r;
    }
  }
  if (newest === undefined) {
    return undefined;
  }
  const inForce = readBulletin(newest.text.en ?? "");
  if (inForce === undefined) {
    return `the in-force list of ${newest.identifier} could not be read`;
  }
  const listed = new Set<WarningKey>(warnings.map((w) => w.key));
  const missing = inForce.filter((k) => !listed.has(k));
  const first = missing[0];
  const more = missing.length > 1 ? `, and ${missing.length - 1} more` : "";
  return first === undefined
    ? undefined
    : `${first} is in force by ${newest.identifier} and not on the page${more}`;
}

/**
 * The first reason the read is not the whole list: the heading or the table, then the items
 * not read, then an empty list, then the bulletin.
 */
function failureOf(
  marker: string | undefined,
  unmapped: readonly string[],
  warnings: readonly WarningObservation[]
): ReadFailure | undefined {
  if (marker !== undefined) {
    return { kind: "completenessMarker", detail: `the HHI page: ${marker}` };
  }
  if (unmapped.length > 0) {
    return {
      kind: "unmappedItems",
      detail: `the HHI page: ${unmapped.length} items not understood, first: ${unmapped[0] ?? ""}`
    };
  }
  const why =
    warnings.length === 0
      ? "the table lists no warning, and no empty list has been seen"
      : bulletinCheck(warnings);
  return why === undefined
    ? undefined
    : { kind: "completenessMarker", detail: `the HHI page: ${why}` };
}

/**
 * The oldest heading time a page read as complete may have. The time moves when the list
 * changes; the HHI numbered 455 warnings by 11 December 2026, more than one a day (plan §6.1).
 */
export const MAX_PAGE_AGE_MS = 7 * 24 * HOUR_MS;

/**
 * The page is the whole list in force when its heading's time reads and is no more than
 * `MAX_PAGE_AGE_MS` old, its table has its header
 * and ends in a page that ends, every row reads as a warning, no warning is listed twice, the
 * table is not empty, and a bulletin on the page has all its warnings on it. The page states
 * no count (plan §2.15).
 */
async function read(ctx: ReadContext): Promise<SourceRead> {
  const fetched = await fetchText(HHI_PAGE, ctx, "the HHI page");
  if (!fetched.ok) {
    return incomplete(HHI_HR.id, ctx.now(), fetched.failure);
  }
  const nowMs = ctx.now();
  const table = readTable(fetched.body);
  const warnings: WarningObservation[] = [];
  const unmapped = [...table.unread];
  const seen = new Set<WarningKey>();
  for (const w of table.warnings) {
    const mapped = mapWarning(w, nowMs);
    if (typeof mapped === "string") {
      unmapped.push(mapped);
    } else if (seen.has(mapped.key)) {
      unmapped.push(`${mapped.identifier} is listed twice`);
    } else {
      seen.add(mapped.key);
      warnings.push(mapped);
    }
  }
  const stampMs = inForceMs(fetched.body);
  const marker =
    stampMs === undefined
      ? "the page has no 'in force' heading with a time that reads"
      : (pageTooOld(stampMs, nowMs, MAX_PAGE_AGE_MS) ?? table.broken);
  const failure = failureOf(marker, unmapped, warnings);
  return failure === undefined
    ? { outcome: "complete", sourceId: HHI_HR.id, at: toIso(nowMs), warnings }
    : incomplete(HHI_HR.id, nowMs, failure, warnings);
}

export const hhiHr: SourceAdapter = { descriptor: HHI_HR, read };
