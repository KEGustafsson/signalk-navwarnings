import { warningKey } from "../foundation/key";
import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningKind,
  WarningObservation
} from "../foundation/model";
import { HOUR_MS, MINUTE_MS, toIso } from "../foundation/time";
import type { NavWarnIdentifier } from "../text/identifier";
import { locateText, readTextEnd, type TextEnd, type TextLocation } from "../text/warning-text";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText } from "./bounded-fetch";
import { BR_SOURCE, decodeHtml, slices, withoutTags } from "./html";

/**
 * The Argentine Naval Hydrographic Service's pages of radio warnings in force
 * (plan §2.2): NAVAREA VI (`op=8`) and the coastal warnings (`op=9`). Each page
 * gives the list twice, in English and in Spanish, each list under its own
 * "Updated on" stamp in a `<pre>` of `<H2>` headings, `NAVAREA - 0425-2026 -
 * 11/12/2026`, each followed by the warning's text. Markup as read on
 * 2026-12-12; `fixtures/shn-navarea-vi/` and `fixtures/shn-coastal/` hold that
 * read. The site states no terms of use; its footer reads "© Copyright - Todos
 * los Derechos Reservados - Servicio de Hidrografía Naval".
 */
export const SHN_PAGE = "https://www.hidro.gov.ar/nautica/RadioavisosNauticos.asp";
const ATTRIBUTION = "Servicio de Hidrografía Naval (SHN), Argentina";
const LICENCE =
  "terms not stated by the service; the site footer reads © Servicio de Hidrografía Naval, all rights reserved";
/** NAVAREA VI with a margin: the coast from Uruguay to Cape Horn, 20°W, the Antarctic. */
const SERVICE_AREA: SourceDescriptor["serviceArea"] = [-75, -80, -10, -30];

export const SHN_NAVAREA_VI: SourceDescriptor = {
  id: "shn-navarea-vi",
  name: "SHN Argentina NAVAREA VI",
  area: "NAVAREA VI: the South-West Atlantic off Argentina and Uruguay, and the Antarctic south of it",
  serviceArea: SERVICE_AREA,
  attribution: ATTRIBUTION,
  licence: LICENCE,
  licenceUrl: `${SHN_PAGE}?op=8`,
  region: "south-america",
  defaultIntervalMs: 30 * MINUTE_MS
};

export const SHN_COASTAL: SourceDescriptor = {
  id: "shn-coastal",
  name: "SHN Argentina coastal",
  area: "Argentine coastal warnings, series M to R: Tierra del Fuego to the Río de la Plata and the Uruguayan coast",
  serviceArea: SERVICE_AREA,
  attribution: ATTRIBUTION,
  licence: LICENCE,
  licenceUrl: `${SHN_PAGE}?op=9`,
  region: "south-america",
  defaultIntervalMs: 30 * MINUTE_MS
};

/** Argentina keeps UTC-3 all year. The pages' dates are Argentine dates. */
const ARGENTINE_OFFSET_MS = 3 * HOUR_MS;
const DAY_MS = 24 * HOUR_MS;
/**
 * A stamp whose day ended more than this before the read is not the current list. On
 * 2026-12-12 all four warning pages were stamped that day.
 */
export const MAX_STAMP_AGE_MS = 2 * DAY_MS;

/** One heading and the text under it, in one language. */
interface Listing {
  /** `NAVAREA - 0425-2026 - 11/12/2026`, white space collapsed. */
  readonly header: string;
  readonly text: string;
}

/** One language's list: its stamp, its warnings, and why it is not the whole list, if it is not. */
interface Section {
  readonly stampMs: number;
  readonly items: readonly Listing[];
  readonly problem?: string;
}

interface Language {
  readonly name: string;
  readonly stamp: string;
}

const ENGLISH: Language = { name: "English", stamp: "Updated on:" };
const SPANISH: Language = { name: "Spanish", stamp: "Actualizado:" };

/** `11/12/2026` as the start of that day in Argentina, or `undefined` when it is no date. */
export function argentineDateMs(day: string, month: string, year: string): number | undefined {
  const d = new Date(0);
  d.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  const valid =
    d.getUTCFullYear() === Number(year) &&
    d.getUTCMonth() === Number(month) - 1 &&
    d.getUTCDate() === Number(day);
  return valid ? d.getTime() + ARGENTINE_OFFSET_MS : undefined;
}

const STAMP_DATE = /^\s*(\d{2})\/(\d{2})\/(\d{4})\s*<\/p>/i;

const BR = new RegExp(BR_SOURCE, "gi");

/**
 * The text of a heading or a warning: `<br>` as a line break, other tags dropped in one
 * forward read.
 */
function textOf(html: string): string {
  return decodeHtml(withoutTags(html.replace(BR, "\n")))
    .replace(/\r\n?/g, "\n")
    .trim();
}

/**
 * The items of one `<pre>`: each `<H2>` heading and the markup up to the next.
 * Anything before the first heading besides white space is unread: a message from the
 * page in another form must not read as a list without it.
 */
function itemsOf(pre: string): { items: Listing[]; before: string } {
  const headings = slices(pre, "<H2>", "</H2>");
  const items = headings.map((h, i) => ({
    header: textOf(h.inner).replace(/\s+/g, " "),
    text: textOf(pre.slice(h.end, headings[i + 1]?.start ?? pre.length))
  }));
  return { items, before: pre.slice(0, headings[0]?.start ?? pre.length).trim() };
}

/** The date of the stamp at `at`, or `undefined` when it is no date. */
function stampAt(html: string, at: number, language: Language): number | undefined {
  const date = STAMP_DATE.exec(html.slice(at + language.stamp.length, at + 64));
  return date === null ? undefined : argentineDateMs(date[1] ?? "", date[2] ?? "", date[3] ?? "");
}

/**
 * The inside of the list after the stamp at `at`, or why there is none: the first `<pre>`
 * after the stamp, closing before the other language's stamp. The English list comes first
 * on the page, and only the Spanish stamp after it shows it is not the Spanish list: with
 * no Spanish stamp, a page missing its English list would give the Spanish one as English.
 */
function listAt(html: string, at: number, language: Language): { inner: string } | string {
  let limit = html.length;
  for (const other of [ENGLISH, SPANISH]) {
    const i = other === language ? -1 : html.indexOf(other.stamp, at);
    if (i > at && i < limit) {
      limit = i;
    }
  }
  const open = html.indexOf("<pre", at);
  const body = open < 0 ? -1 : html.indexOf(">", open) + 1;
  const close = body <= 0 ? -1 : html.indexOf("</pre>", body);
  if (language === ENGLISH && limit === html.length) {
    return `the English list is not followed by the "${SPANISH.stamp}" stamp, so it may be the Spanish list`;
  }
  if (open >= limit || close >= limit) {
    return `the ${language.name} list has no list of its own before the next stamp`;
  }
  return close < 0 ? `the ${language.name} list does not end` : { inner: html.slice(body, close) };
}

/** Why a list that reads is not the whole list, or `undefined` when it is. */
function sectionProblem(
  html: string,
  at: number,
  language: Language,
  stale: string | undefined,
  read: { items: readonly Listing[]; before: string }
): string | undefined {
  if (html.indexOf(language.stamp, at + language.stamp.length) >= 0) {
    return `the page has more than one ${language.name} list`;
  }
  if (stale !== undefined) {
    return stale;
  }
  if (read.before !== "") {
    return `the ${language.name} list holds "${read.before.slice(0, 60)}" before its first warning`;
  }
  // How the page shows an empty list is not known: a list read as empty would withdraw
  // every warning, so it is no complete read until a recorded page shows the form.
  return read.items.length === 0 ? `the ${language.name} list names no warning` : undefined;
}

/**
 * One language's list: its stamp, then the first `<pre>` after it, which must close.
 * The English list comes first on the page and the Spanish one after it. Only a list with no
 * stamp that reads, or one that is not in its place or does not end, gives no warnings: a
 * stamp over 2 days old or text before the first warning makes the read incomplete, and the
 * warnings are still read.
 */
function sectionOf(html: string, language: Language, nowMs: number): Section | string {
  const at = html.indexOf(language.stamp);
  if (at < 0) {
    return `the ${language.name} list has no "${language.stamp}" stamp`;
  }
  const stampMs = stampAt(html, at, language);
  if (stampMs === undefined) {
    return `the ${language.name} "${language.stamp}" stamp is no date`;
  }
  const list = listAt(html, at, language);
  if (typeof list === "string") {
    return list;
  }
  const read = itemsOf(list.inner);
  const stale =
    nowMs > stampMs + DAY_MS + MAX_STAMP_AGE_MS
      ? `the ${language.name} list is stamped ${toIso(stampMs).slice(0, 10)}, over 2 days before the read`
      : undefined;
  const problem = sectionProblem(html, at, language, stale, read);
  return { stampMs, items: read.items, ...(problem === undefined ? {} : { problem }) };
}

/** How many times `text` is in `html`. */
function count(html: string, text: string): number {
  let n = 0;
  for (let at = html.indexOf(text); at >= 0; at = html.indexOf(text, at + text.length)) {
    n += 1;
  }
  return n;
}

/** How each page names its warnings. */
interface Series {
  readonly descriptor: SourceDescriptor;
  readonly kind: WarningKind;
  readonly label: string;
  readonly url: string;
  /** The heading's identity, or `undefined` when it is not this page's. */
  readonly identify: (m: RegExpExecArray) => Identity | undefined;
}

interface Identity {
  readonly authority: string;
  readonly series?: string;
  readonly area: string;
}

/** `NAVAREA - 0425-2026 - 11/12/2026`, `COSTERO M - 0022-2026 - 10/12/2026`. */
const HEADER = /^(NAVAREA|COSTERO ([A-Z])) - (\d{1,4})-(\d{4}) - (\d{2})\/(\d{2})\/(\d{4})$/;

function identityOf(header: string, series: Series): (NavWarnIdentifier & Identity) | undefined {
  const m = HEADER.exec(header);
  const who = m === null ? undefined : series.identify(m);
  if (m === null || who === undefined) {
    return undefined;
  }
  const id = { ...who, number: Number(m[3]), year: Number(m[4]) };
  const key = warningKey(id);
  return key === undefined ? undefined : { ...id, key };
}

/** The first line of the text that is not the area's own name: the place the warning is for. */
function localityOf(text: string, area: string): string | undefined {
  return text
    .split("\n")
    .map((line) => line.trim().replace(/[.,]$/, ""))
    .find((line) => line !== "" && line !== area);
}

/**
 * A coordinate with its hemisphere in brackets, `35-20,680´(S)`, as `COSTERO Q - 0172-2026`
 * writes its corners. The text parser does not read the form (plan §13).
 */
const BRACKETED_HEMISPHERE = /\d{1,3}-\d{2}(?:[.,]\d+)?[´'’]?\((?:N|S|E|W)\)/i;

/**
 * The shapes in the text (plan §5). A text whose corners are all written with the hemisphere
 * in brackets would read as one that "gives no position"; the reason names the form instead,
 * so the warning does not read as one without a place.
 */
function locate(text: string, lang: string, series: Series): TextLocation {
  const location = locateText(text, lang, series.descriptor.serviceArea);
  const bracketed = BRACKETED_HEMISPHERE.exec(text);
  if (location.unlocatedReason !== "the text gives no position" || bracketed === null) {
    return location;
  }
  return {
    geometry: location.geometry,
    unlocatedReason: `no position could be read from the text: "${bracketed[0]}" has its hemisphere in brackets, which is not read`
  };
}

/** Why a warning read from its Spanish text has no geometry. */
const SPANISH_ONLY =
  "the warning has no English text, and positions are read from English text only";

/** The heading's date, `11/12/2026`, as the start of that day in Argentina. */
function issuedOf(header: string): number | undefined {
  const date = HEADER.exec(header);
  return date === null ? undefined : argentineDateMs(date[5] ?? "", date[6] ?? "", date[7] ?? "");
}

/** Each language's text as the page gives it. */
function textsOf(en: Listing | undefined, es: Listing | undefined): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [lang, listing] of [
    ["en", en],
    ["es", es]
  ] as const) {
    if (listing !== undefined && listing.text !== "") {
      text[lang] = listing.text;
    }
  }
  return text;
}

/**
 * A warning from its English and Spanish listings, or the reason it cannot be one.
 * Positions and end times are read from the English text only. A warning with no English
 * text keeps its Spanish text and is unlocated. `nowMs`, the time of the read, places an end
 * time when the heading's date does not read.
 */
export function mapListing(
  en: Listing | undefined,
  es: Listing | undefined,
  series: Series,
  nowMs: number
): WarningObservation | string {
  // The English listing, unless its text is empty and the Spanish one's is not.
  const first =
    en !== undefined && (en.text !== "" || es === undefined || es.text === "") ? en : es;
  if (first === undefined) {
    return "a warning with no listing";
  }
  const id = identityOf(first.header, series);
  if (id === undefined) {
    return `"${first.header}" is not a heading of ${series.label}`;
  }
  const lang = first === en ? "en" : "es";
  if (first.text === "") {
    return `${first.header} has no text`;
  }
  const issuedMs = issuedOf(first.header);
  // Positions, extents and end times are read in English wording only: a Spanish text would
  // give its points without the distances that widen them, so it gives none.
  const location: TextLocation =
    lang === "en"
      ? locate(first.text, lang, series)
      : { geometry: [], unlocatedReason: SPANISH_ONLY };
  const end: TextEnd =
    lang === "en" ? readTextEnd(first.text, id, issuedMs, nowMs) : { cancels: [] };
  const locality = localityOf(first.text, id.area);
  return {
    key: id.key,
    authority: id.authority,
    identifier: first.header.slice(0, first.header.lastIndexOf(" - ")),
    kind: series.kind,
    text: textsOf(en, es),
    ...(issuedMs === undefined ? {} : { issued: toIso(issuedMs) }),
    ...(end.validUntil === undefined ? {} : { validUntil: end.validUntil }),
    cancels: end.cancels,
    geometry: location.geometry,
    ...(location.unlocatedReason === undefined
      ? {}
      : { unlocatedReason: location.unlocatedReason }),
    area: id.area,
    ...(locality === undefined ? {} : { locality }),
    link: series.url
  };
}

/** Each heading once, in page order, with its English and Spanish listing. */
function byHeading(
  en: readonly Listing[],
  es: readonly Listing[]
): { pairs: Map<string, { en?: Listing; es?: Listing }>; problem?: string } {
  const pairs = new Map<string, { en?: Listing; es?: Listing }>();
  let problem: string | undefined;
  const add = (lang: "en" | "es", listing: Listing): void => {
    const id = listing.header.slice(0, listing.header.lastIndexOf(" - ")) || listing.header;
    const pair = pairs.get(id) ?? {};
    if (pair[lang] !== undefined) {
      // The first listing stays the warning: a second one under the same heading may be
      // another warning's text, and is no reason to change what the first says.
      problem ??= `${id} is listed twice in the ${lang === "en" ? "English" : "Spanish"} list`;
      return;
    }
    pairs.set(id, { ...pair, [lang]: listing });
  };
  en.forEach((l) => add("en", l));
  es.forEach((l) => add("es", l));
  for (const [id, pair] of pairs) {
    if (pair.en === undefined || pair.es === undefined) {
      problem ??= `${id} is in the ${pair.en === undefined ? "Spanish" : "English"} list only`;
    }
  }
  return { pairs, ...(problem === undefined ? {} : { problem }) };
}

/**
 * Why the page is not the whole list in force, or `undefined` when it is (plan §6.1).
 * Complete: the page ends with `</html>`, the English and the Spanish lists each have a
 * stamp that is a date no more than 2 days old and a `<pre>` that closes and holds only
 * headed warnings, and the two lists name the same warnings, each once.
 */
function failureOf(
  label: string,
  html: string,
  sections: readonly (Section | string)[],
  pairing: string | undefined,
  unmapped: readonly string[]
): ReadFailure | undefined {
  if (!html.trimEnd().toLowerCase().endsWith("</html>")) {
    return { kind: "completenessMarker", detail: `${label}: the page does not end` };
  }
  const missing =
    sections
      .map((s) => (typeof s === "string" ? s : s.problem))
      .find((p): p is string => p !== undefined) ?? pairing;
  if (missing !== undefined) {
    return { kind: "completenessMarker", detail: `${label}: ${missing}` };
  }
  return unmapped.length === 0
    ? undefined
    : {
        kind: "unmappedItems",
        detail: `${label}: ${unmapped.length} items not understood, first: ${unmapped[0] ?? ""}`
      };
}

function adapterFor(series: Series): SourceAdapter {
  const { descriptor, label, url } = series;
  async function read(ctx: ReadContext): Promise<SourceRead> {
    const fetched = await fetchText(url, ctx, label);
    if (!fetched.ok) {
      return incomplete(descriptor.id, ctx.now(), fetched.failure);
    }
    const nowMs = ctx.now();
    const html = fetched.body;
    const en = sectionOf(html, ENGLISH, nowMs);
    const es = sectionOf(html, SPANISH, nowMs);
    const items = (s: Section | string): readonly Listing[] =>
      typeof s === "string" ? [] : s.items;
    const { pairs, problem } = byHeading(items(en), items(es));
    const warnings: WarningObservation[] = [];
    const unmapped: string[] = [];
    for (const pair of pairs.values()) {
      const mapped = mapListing(pair.en, pair.es, series, nowMs);
      if (typeof mapped === "string") {
        unmapped.push(mapped);
        continue;
      }
      warnings.push(mapped);
      // A listing with no text may be one cut short: the warning is read from the other.
      const empty = [pair.en, pair.es].find((l) => l !== undefined && l.text === "");
      if (empty !== undefined) {
        unmapped.push(`${mapped.identifier} has a listing with no text`);
      }
    }
    // Every heading on the page is one of the two lists': a warning moved out of both, to a
    // second copy or anywhere else, would leave two lists that agree and read as gone.
    const read = items(en).length + items(es).length;
    const headings = count(html, "<H2>");
    const outside =
      headings > read
        ? `the page has ${headings - read} warning headings outside its two lists`
        : undefined;
    const failure = failureOf(label, html, [en, es], outside ?? problem, unmapped);
    return failure === undefined
      ? { outcome: "complete", sourceId: descriptor.id, at: toIso(nowMs), warnings }
      : incomplete(descriptor.id, nowMs, failure, warnings);
  }
  return { descriptor, read };
}

export const shnNavareaVi = adapterFor({
  descriptor: SHN_NAVAREA_VI,
  kind: "navarea",
  label: "the SHN NAVAREA VI page",
  url: `${SHN_PAGE}?op=8`,
  identify: (m) =>
    m[1] === "NAVAREA" ? { authority: "NAVAREA VI", area: "NAVAREA VI" } : undefined
});

export const shnCoastal = adapterFor({
  descriptor: SHN_COASTAL,
  kind: "coastal",
  label: "the SHN coastal page",
  url: `${SHN_PAGE}?op=9`,
  identify: (m) =>
    m[2] === undefined
      ? undefined
      : { authority: "SHN COSTERO", series: m[2], area: `COSTERO ${m[2]}` }
});
