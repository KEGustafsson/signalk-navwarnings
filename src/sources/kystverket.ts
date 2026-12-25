import { keyAuthority, warningKey, type WarningKey } from "../foundation/key";
import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningObservation
} from "../foundation/model";
import { MINUTE_MS, parseIso, toIso } from "../foundation/time";
import { dateTimeGroupIn, readDateTimeGroups } from "../text/dtg";
import { cancelsNow, type NavWarnIdentifier } from "../text/identifier";
import { locateText, readTextEnd } from "../text/warning-text";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText } from "./bounded-fetch";
import { gridCountCheck, gridItems, gridRows, gridShape, type GridRow } from "./aspnet-grid";
import { elements, htmlText, type Slice } from "./html";
import { weeklyListTooOld } from "./page-age";

/**
 * Kystverket's two report pages of warnings in force (plan §2.2), as read on 2026-12-12 and
 * recorded in `fixtures/kystverket-navarea-xix/` and `fixtures/kystverket-coastal/`. Both are
 * an ASP.NET GridView (`id="GridView1"`) with one row per warning. Neither page states a
 * licence or terms of use.
 */
const BASE = "https://kyvreports.kystverket.no/NavcoReport";
const ATTRIBUTION = "Norwegian Coastal Administration (Kystverket)";
const LICENCE = "terms not stated by the service";

export const KYSTVERKET_NAVAREA_XIX: SourceDescriptor = {
  id: "kystverket-navarea-xix",
  name: "Kystverket NAVAREA XIX",
  area: "NAVAREA XIX: the Norwegian Sea, the Greenland Sea and the western Barents Sea",
  serviceArea: [-45, 60, 45, 90],
  attribution: ATTRIBUTION,
  licence: LICENCE,
  licenceUrl: `${BASE}/navareaxixvarsler.aspx`,
  region: "arctic",
  defaultIntervalMs: 30 * MINUTE_MS
};

export const KYSTVERKET_COASTAL: SourceDescriptor = {
  id: "kystverket-coastal",
  name: "Kystverket coastal warnings",
  area: "Norwegian coastal waters and Svalbard",
  serviceArea: [-10, 57, 35, 82],
  attribution: ATTRIBUTION,
  licence: LICENCE,
  licenceUrl: `${BASE}/navigasjonsvarsler.aspx`,
  region: "north-sea",
  defaultIntervalMs: 30 * MINUTE_MS
};

export const KYSTVERKET_PAGES = {
  [KYSTVERKET_NAVAREA_XIX.id]: `${BASE}/navareaxixvarsler.aspx`,
  [KYSTVERKET_COASTAL.id]: `${BASE}/navigasjonsvarsler.aspx`
} as const;

/** One row as the source writes it, before it is a warning. */
interface PageWarning {
  readonly authority: string;
  readonly identifier: string;
  readonly number: number;
  readonly year: number;
  readonly text: Readonly<Record<string, string>>;
  /** The language positions are read from. */
  readonly lang: string;
  readonly issuedMs?: number;
  /** Why a cell that is no part of the identity did not read; the read is then incomplete. */
  readonly irregular?: string;
}

function yearOf(written: string): number {
  return written.length === 2 ? 2000 + Number(written) : Number(written);
}

function idOf(w: PageWarning): NavWarnIdentifier | undefined {
  const key = warningKey({ authority: w.authority, number: w.number, year: w.year });
  return key === undefined
    ? undefined
    : { authority: w.authority, number: w.number, year: w.year, key };
}

// `CANCEL NAVAREA XIX 143/26`, `CANCEL NAVAREA XIX 12/26 AND 13/26`.
const NAVAREA_NUMBER = String.raw`(\d{1,4})\/(\d{4}|\d{2})(?!\d)`;
const CANCEL_NAVAREA = new RegExp(
  String.raw`\bCANCEL\s+NAVAREA\s+([IVXL]+)\s+((?:${NAVAREA_NUMBER}(?:\s*(?:,\s*AND\b|,|AND|&)\s*)?)+)`,
  "g"
);

/** The NAVAREA warnings `text` cancels, other than `own`. */
export function readNavareaCancels(text: string, own: WarningKey | undefined): WarningKey[] {
  const keys = new Set<WarningKey>();
  const upper = text.toUpperCase();
  for (const m of upper.matchAll(CANCEL_NAVAREA)) {
    if (!cancelsNow(upper, m.index, m.index + m[0].length)) {
      continue;
    }
    for (const n of (m[2] ?? "").matchAll(new RegExp(NAVAREA_NUMBER, "g"))) {
      const key = warningKey({
        authority: `NAVAREA ${m[1] ?? ""}`,
        number: Number(n[1]),
        year: yearOf(n[2] ?? "")
      });
      if (key !== undefined && key !== own) {
        keys.add(key);
      }
    }
  }
  return [...keys];
}

function mapWarning(
  w: PageWarning,
  descriptor: SourceDescriptor,
  link: string,
  anchorMs: number
): WarningObservation | string {
  const id = idOf(w);
  const text = w.text[w.lang] ?? "";
  if (id === undefined) {
    return `"${w.identifier}" is not a warning number`;
  }
  if (text === "") {
    return `${w.identifier} has no text`;
  }
  const location = locateText(text, w.lang, descriptor.serviceArea);
  const end = readTextEnd(text, id, w.issuedMs, anchorMs);
  const navarea = w.authority.startsWith("NAVAREA");
  // `CANCEL NAV WARN nnn/yy` keys as `<authority> NAV WARN`, which names neither page's series,
  // and the store applies a cancellation only within its own authority (plan §6.3): only those
  // of the warning's own authority are kept.
  const cancels = [...end.cancels, ...(navarea ? readNavareaCancels(text, id.key) : [])].filter(
    (k) => keyAuthority(k) === keyAuthority(id.key)
  );
  return {
    key: id.key,
    authority: w.authority,
    identifier: w.identifier,
    kind: navarea ? "navarea" : "coastal",
    text: w.text,
    ...(w.issuedMs === undefined ? {} : { issued: toIso(w.issuedMs) }),
    ...(end.validUntil === undefined ? {} : { validUntil: end.validUntil }),
    cancels: [...new Set(cancels)],
    geometry: location.geometry,
    ...(location.unlocatedReason === undefined
      ? {}
      : { unlocatedReason: location.unlocatedReason }),
    link
  };
}

// --- NAVAREA XIX ---------------------------------------------------------------------------

const NAVAREA_ROW =
  /^\s*<td>\s*<table[^>]*>\s*<tr><td[^>]*>Number:<\/td><td[^>]*>([^<]*)<\/td><\/tr>\s*<tr><td[^>]*>Date:<\/td><td[^>]*>([^<]*)<\/td><\/tr>\s*<tr><td[^>]*>Warning:<\/td><td[^>]*>([\s\S]*)<\/td><\/tr>\s*<\/table>\s*<\/td>\s*$/;
const NAVAREA_HEADING = /^NAVAREA XIX \d{1,4}\/(?:\d{4}|\d{2})$/;
const WHITE = /^\s*$/;

/** `145/26` as number and year, or `undefined`. */
function navareaNumber(written: string): { number: number; year: number } | undefined {
  const m = /^\s*(\d{1,4})\/(\d{4}|\d{2})\s*$/.exec(written);
  return m === null ? undefined : { number: Number(m[1]), year: yearOf(m[2] ?? "") };
}

/** The number the text's first line gives, `NAVAREA XIX 145/26`, when it gives one. */
function textHeading(text: string): { number: number; year: number } | undefined {
  const first = (text.split("\n", 1)[0] ?? "").replace(/\s+/g, " ");
  return NAVAREA_HEADING.test(first)
    ? navareaNumber(first.slice("NAVAREA XIX ".length))
    : undefined;
}

/**
 * A NAVAREA row: `Number:` `145/26`, `Date:` `120630 UTC dec 26`, `Warning:` the text, whose
 * first line, when it is `NAVAREA XIX nnn/yy`, must name the same number.
 */
export function navareaRow(inner: string): PageWarning | string {
  const m = NAVAREA_ROW.exec(inner);
  const id = navareaNumber(m?.[1] ?? "");
  if (m === null || id === undefined) {
    return `a row that is not Number, Date and Warning: "${htmlText(inner).slice(0, 60)}"`;
  }
  const written = (m[1] ?? "").trim();
  const text = htmlText(m[3] ?? "");
  const heading = textHeading(text);
  if (heading !== undefined && (heading.number !== id.number || heading.year !== id.year)) {
    return `the row numbered ${written} holds the text of ${text.split("\n", 1)[0] ?? ""}`;
  }
  const group = readDateTimeGroups(htmlText(m[2] ?? "").toUpperCase())[0];
  const issuedMs = group === undefined ? undefined : dateTimeGroupIn(group, group.year ?? id.year);
  return {
    authority: "NAVAREA XIX",
    identifier: `NAVAREA XIX ${written}`,
    ...id,
    text: { en: text },
    lang: "en",
    ...(issuedMs === undefined
      ? { irregular: `the date of NAVAREA XIX ${written} does not read` }
      : { issuedMs })
  };
}

const IN_FORCE = /^\d+\.\s*NAVAREA XIX WARNINGS IN ?FORCE\b.*$/m;
const SERIES = /^(\d{4}) SERIES:\s*(NIL|\d{1,4}(?:\s*,\s*\d{1,4})*)\s*\.?$/;

/**
 * The numbers an in-force bulletin lists, as `number/year`, or `undefined` when `text` is no
 * bulletin, or a reason when it is one whose list does not read. As on 2026-12-12:
 * `1. NAVAREA XIX WARNINGS INFORCE AT 111905 UTC DEC 26` and on the lines after it, up to the
 * next numbered item, `2026 SERIES: 114, 142, 144, 145.`, one line per year.
 */
export function inForceList(text: string): { year: number; number: number }[] | string | undefined {
  const upper = text.toUpperCase();
  const head = IN_FORCE.exec(upper);
  if (head === null) {
    return undefined;
  }
  const lines = upper
    .slice(head.index + head[0].length)
    .split("\n")
    .slice(1);
  const next = lines.findIndex((l) => /^\s*\d+\.\s/.test(l));
  const body = (next < 0 ? lines : lines.slice(0, next)).join(" ").replace(/\s+/g, " ").trim();
  const listed: { year: number; number: number }[] = [];
  for (const piece of body === "" ? [] : body.split(/ (?=\d{4} SERIES:)/)) {
    const m = SERIES.exec(piece);
    if (m === null) {
      return `"${piece.slice(0, 60)}" is not a list of numbers`;
    }
    for (const n of m[2] === "NIL" ? [] : (m[2] ?? "").split(",")) {
      listed.push({ year: Number(m[1]), number: Number(n) });
    }
  }
  return listed.length > 0 || body !== "" ? listed : "the bulletin lists no year";
}

/**
 * Plan §6.1 for NAVAREA XIX: the page's newest in-force bulletin, and every number it lists
 * is on the page or cancelled by a warning on the page. On 2026-12-12, 145/26 listed 114, 142,
 * 144 and 145, and the page held those four. A warning cancelled after the bulletin by one
 * on the page is gone from the page and accounted for; one that ended at its own time is gone
 * and not, so the read is incomplete until the next bulletin. The bulletin is weekly, so a page whose
 * newest item is over two weeks old is a stale copy.
 */
function navareaCompleteness(
  rows: readonly PageWarning[],
  warnings: readonly WarningObservation[],
  nowMs: number
): string | undefined {
  const old = weeklyListTooOld(
    rows.map((w) => w.issuedMs),
    nowMs
  );
  if (old !== undefined) {
    return old;
  }
  const bulletins = rows
    .map((w) => ({ w, list: inForceList(w.text.en ?? "") }))
    .filter((b) => b.list !== undefined)
    .sort((a, b) => b.w.year - a.w.year || b.w.number - a.w.number);
  const newest = bulletins[0];
  if (newest === undefined) {
    return "the page has no in-force bulletin";
  }
  if (typeof newest.list === "string") {
    return `the in-force list of ${newest.w.identifier} does not read: ${newest.list}`;
  }
  const held = new Set<string>(warnings.map((w) => w.key));
  for (const w of warnings) {
    for (const k of w.cancels) {
      held.add(k);
    }
  }
  const missing = (newest.list ?? []).filter(
    (n) => !held.has(warningKey({ authority: "NAVAREA XIX", ...n }) ?? "")
  );
  const first = missing[0];
  return first === undefined
    ? undefined
    : `${newest.w.identifier} lists ${first.number}/${first.year}${
        missing.length > 1 ? ` and ${missing.length - 1} more` : ""
      }, which the page does not hold`;
}

// --- Coastal warnings ----------------------------------------------------------------------

const COASTAL_TIME = /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2}) UTC$/;

/** `12.12.2026 02:52 UTC`, or `undefined` when it is no time. */
export function coastalTimeMs(written: string): number | undefined {
  const m = COASTAL_TIME.exec(written.trim());
  return m === null ? undefined : parseIso(`${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:00Z`);
}

/** Whether `inner` holds nothing besides `cells` but white space, read forward once. */
function onlyCells(inner: string, cells: readonly Slice[]): boolean {
  let at = 0;
  for (const cell of cells) {
    if (!WHITE.test(inner.slice(at, cell.start))) {
      return false;
    }
    at = cell.end;
  }
  return WHITE.test(inner.slice(at));
}

/** A coastal row: `Navco År`, `Nr`, `Kunngjort`, `Varsel` (Norwegian), `Warning` (English). */
export function coastalRow(inner: string): PageWarning | string {
  const tds = elements(inner, "td");
  const cells = tds.map((td: Slice) => htmlText(td.inner));
  const [year = "", number = "", time = "", no = "", en = ""] = cells;
  if (
    cells.length !== 5 ||
    !onlyCells(inner, tds) ||
    !/^\d{4}$/.test(year) ||
    !/^\d{1,4}$/.test(number)
  ) {
    return `a row that is not year, number, time and text: "${cells.join(" | ").slice(0, 60)}"`;
  }
  const identifier = `${number}/${year}`;
  const issuedMs = coastalTimeMs(time);
  return {
    authority: "Kystverket",
    identifier,
    number: Number(number),
    year: Number(year),
    text: { ...(en === "" ? {} : { en }), ...(no === "" ? {} : { no }) },
    lang: en === "" ? "no" : "en",
    ...(issuedMs === undefined
      ? { irregular: `the time of ${identifier}, "${time}", does not read` }
      : { issuedMs })
  };
}

// --- Both pages ----------------------------------------------------------------------------

interface PageKind {
  readonly header: readonly string[];
  readonly row: (inner: string) => PageWarning | string;
  readonly completeness: (
    rows: readonly PageWarning[],
    warnings: readonly WarningObservation[],
    nowMs: number
  ) => string | undefined;
}

const NAVAREA_PAGE: PageKind = {
  header: ["NAVAREA XIX Warnings"],
  row: navareaRow,
  completeness: navareaCompleteness
};

const COASTAL_PAGE: PageKind = {
  header: ["Navco År", "Nr", "Kunngjort", "Varsel", "Warning"],
  row: coastalRow,
  // The page lists no bulletin; its own row count (`countCheck`) is the marker.
  completeness: () => undefined
};

function failureOf(label: string, kind: ReadFailure["kind"], detail: string): ReadFailure {
  return { kind, detail: `${label}: ${detail}` };
}

interface Mapped {
  readonly warnings: WarningObservation[];
  readonly rows: PageWarning[];
  /** Rows not mapped, and cells that did not read. */
  readonly unread: string[];
}

function mapRows(
  rows: readonly GridRow[],
  page: PageKind,
  descriptor: SourceDescriptor,
  anchorMs: number
): Mapped {
  const link = KYSTVERKET_PAGES[descriptor.id] ?? BASE;
  const out: Mapped = { warnings: [], rows: [], unread: [] };
  const keys = new Set<string>();
  for (const row of rows) {
    const read = page.row(row.inner);
    if (typeof read === "string") {
      out.unread.push(read);
      continue;
    }
    const mapped = mapWarning(read, descriptor, link, anchorMs);
    if (typeof mapped === "string") {
      out.unread.push(mapped);
      continue;
    }
    if (keys.has(mapped.key)) {
      out.unread.push(`${mapped.identifier} is listed twice`);
      continue;
    }
    keys.add(mapped.key);
    out.rows.push(read);
    out.warnings.push(mapped);
    if (read.irregular !== undefined) {
      out.unread.push(read.irregular);
    }
  }
  return out;
}

function adapterFor(descriptor: SourceDescriptor, page: PageKind, label: string): SourceAdapter {
  const url = KYSTVERKET_PAGES[descriptor.id] ?? BASE;
  async function read(ctx: ReadContext): Promise<SourceRead> {
    const fetched = await fetchText(url, ctx, label);
    if (!fetched.ok) {
      return incomplete(descriptor.id, ctx.now(), fetched.failure);
    }
    const nowMs = ctx.now();
    const html = fetched.body;
    const rows = gridRows(html);
    if (typeof rows === "string") {
      return incomplete(descriptor.id, nowMs, failureOf(label, "parse", rows));
    }
    // A page not whole as a page still gives the warnings in its item rows (plan §6.1): the
    // read is incomplete, so they are added and nothing is withdrawn.
    const shape = gridShape(html, rows, page.header);
    const data = gridItems(rows);
    const mapped = mapRows(data, page, descriptor, nowMs);
    // The page's shape first, then the count, then rows not read, then the bulletin: a row not
    // read is also missing from the bulletin's view, and the row is the cause to name.
    const count = gridCountCheck(html, data.length);
    const marker = count ?? page.completeness(mapped.rows, mapped.warnings, nowMs);
    const failure =
      shape !== undefined
        ? failureOf(label, "parse", shape)
        : count === undefined && mapped.unread.length > 0
          ? failureOf(
              label,
              "unmappedItems",
              `${mapped.unread.length} items not understood, first: ${mapped.unread[0] ?? ""}`
            )
          : marker === undefined
            ? undefined
            : failureOf(label, "completenessMarker", marker);
    return failure === undefined
      ? {
          outcome: "complete",
          sourceId: descriptor.id,
          at: toIso(nowMs),
          warnings: mapped.warnings
        }
      : incomplete(descriptor.id, nowMs, failure, mapped.warnings);
  }
  return { descriptor, read };
}

export const kystverketNavareaXix = adapterFor(
  KYSTVERKET_NAVAREA_XIX,
  NAVAREA_PAGE,
  "the NAVAREA XIX page"
);
export const kystverketCoastal = adapterFor(KYSTVERKET_COASTAL, COASTAL_PAGE, "the coastal page");
