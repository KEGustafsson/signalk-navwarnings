import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningKind,
  WarningObservation
} from "../foundation/model";
import { HOUR_MS, MINUTE_MS, parseIso, toIso } from "../foundation/time";
import {
  dateTimeGroupIn,
  dateTimeGroupMs,
  readDateTimeGroups,
  SLACK_MS,
  type DateTimeGroup
} from "../text/dtg";
import { readIdentifier, type NavWarnIdentifier } from "../text/identifier";
import { locateText, readTextEnd, type TextEnd } from "../text/warning-text";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText } from "./bounded-fetch";
import { pageTooOld } from "./page-age";
import { decodeHtml, elements, slices, withoutTags, type Slice } from "./html";

/**
 * Sjöfartsverket's pages of warnings in force (plan §2.2): each warning's issue
 * time, identifier and text, under area headings, one warning repeated under
 * every area it concerns. Markup as read on 2026-12-06; `fixtures/sjofartsverket/`
 * holds that read. The pages state no licence (plan §13).
 */
const BASE = "https://navvarn.sjofartsverket.se/en/Navigationsvarningar";
const ATTRIBUTION = "Swedish Maritime Administration (Sjöfartsverket)";
const LICENCE = "No licence stated";
const LICENCE_URL = `${BASE}/`;

export const SJOFARTSVERKET_NAVTEX: SourceDescriptor = {
  id: "sjofartsverket-navtex",
  name: "Sjöfartsverket NAVTEX",
  area: "Baltic Sea, the Sound, the Belts, Kattegat and Skagerrak",
  serviceArea: [4, 53, 31, 67],
  attribution: ATTRIBUTION,
  licence: LICENCE,
  licenceUrl: LICENCE_URL,
  region: "baltic",
  defaultIntervalMs: 30 * MINUTE_MS
};

export const SJOFARTSVERKET_VHF: SourceDescriptor = {
  id: "sjofartsverket-vhf",
  name: "Sjöfartsverket VHF",
  area: "Swedish waters",
  serviceArea: [9, 54, 25, 67],
  attribution: ATTRIBUTION,
  licence: LICENCE,
  licenceUrl: LICENCE_URL,
  region: "baltic",
  defaultIntervalMs: 30 * MINUTE_MS
};

export const SJOFARTSVERKET_PAGES = {
  [SJOFARTSVERKET_NAVTEX.id]: `${BASE}/Navtex`,
  [SJOFARTSVERKET_VHF.id]: `${BASE}/VHF`
} as const;

/** An area as the page's area list names it, with the number of warnings it lists there. */
interface ListedArea {
  readonly index: number;
  readonly name: string;
  readonly count: number;
}

function words(html: string): string {
  return decodeHtml(html).replace(/\s+/g, " ").trim();
}

/** The area list: `<a id="cb-0-link" href="#display-area-0"> Skagerrak (0) </a>`. */
function listedAreas(html: string): ListedArea[] | string {
  const areas: ListedArea[] = [];
  for (const { inner } of slices(html, '<a id="cb-', "</a>")) {
    const link = /^(\d+)-link" href="#display-area-(\d+)">([^<]*)$/.exec(inner);
    const named = link === null ? null : /^(.*) \((\d+)\)$/.exec(words(link[3] ?? ""));
    if (link === null || named === null || link[1] !== link[2]) {
      return "the area list could not be read";
    }
    areas.push({ index: Number(link[1]), name: named[1] ?? "", count: Number(named[2]) });
  }
  return areas.length > 0 ? areas : "the page has no area list";
}

interface PageWarning {
  readonly dtg: string;
  readonly identifier: string;
  readonly text: string;
}

interface AreaBlock {
  readonly index: number;
  readonly heading: string;
  readonly warnings: readonly PageWarning[];
  /** What the block holds besides its heading, its warnings and the "no warnings" line. */
  readonly unread: readonly string[];
}

const WARNING =
  /^\s*(\d{6} UTC [A-Z]{3})\s*<br\s*\/?>\s*<b>([^<]*)<\/b>\s*<span style="white-space: pre-line">([^<]*)<\/span>\s*$/;
const NO_WARNINGS = "No current warnings in the area";

/**
 * The warning's identifier. A heading without its year, as `DANISH NAV WARN 482` over a text
 * that opens with `DANISH NAV WARN 482/26` on the NAVTEX page of 2026-12-12, takes the
 * identifier of the text's first line when that line is one and names the same warning with
 * the heading's authority, number and series. Otherwise the heading stays as written, and a
 * heading that is no identifier makes the read incomplete: the year is never guessed.
 */
function identifierOf(heading: string, text: string): string {
  if (readIdentifier(heading) !== undefined) {
    return heading;
  }
  const first = (text.split("\n", 1)[0] ?? "").replace(/\s+/g, " ").trim();
  const id = readIdentifier(first);
  const same = id === undefined ? undefined : readIdentifier(`${heading}/${id.year}`);
  return id !== undefined && same?.key === id.key ? first : heading;
}

/** `html` without the stretches of `taken`, which are in order and do not overlap. */
function without(html: string, taken: readonly Slice[]): string {
  let rest = "";
  let from = 0;
  for (const t of taken) {
    rest += html.slice(from, t.start);
    from = t.end;
  }
  return rest + html.slice(from);
}

function quote(html: string): string {
  const text = words(withoutTags(html, " "));
  return `"${text.length > 60 ? `${text.slice(0, 60)}...` : text}"`;
}

/**
 * `<div id="display-area-1" ...><h5>Kattegat</h5><p>...</p>...</div>`. Every
 * paragraph, with or without attributes, is a warning or the "no warnings"
 * line, and the block holds nothing else, or what it holds is unread: a
 * message from the page in another form must not read as an empty area.
 */
function areaBlocks(html: string): AreaBlock[] {
  return slices(html, '<div id="display-area-', "</div>").map(({ inner }) => {
    const index = /^(\d+)"/.exec(inner);
    const body = inner.slice(inner.indexOf(">") + 1);
    const heading = elements(body, "h5")[0];
    const paragraphs = elements(body, "p");
    const name = heading === undefined ? "" : words(heading.inner);
    const warnings: PageWarning[] = [];
    const unread: string[] = [];
    for (const p of paragraphs) {
      const m = /^<p>/.test(body.slice(p.start, p.start + 3)) ? WARNING.exec(p.inner) : null;
      if (m !== null) {
        const text = decodeHtml(m[3] ?? "")
          .replace(/\r\n?/g, "\n")
          .trim();
        warnings.push({
          dtg: m[1] ?? "",
          identifier: identifierOf(words(m[2] ?? ""), text),
          text
        });
      } else if (words(p.inner) !== NO_WARNINGS) {
        unread.push(`${quote(p.inner)} in ${name || "an area"}`);
      }
    }
    const taken = [...(heading === undefined ? [] : [heading]), ...paragraphs].sort(
      (a, b) => a.start - b.start
    );
    const rest = without(body, taken);
    if (rest.trim() !== "") {
      unread.push(`${quote(rest)} in ${name || "an area"}`);
    }
    return { index: index === null ? -1 : Number(index[1]), heading: name, warnings, unread };
  });
}

/**
 * The "Latest Update" stamp: a date and a time to the minute, maybe with seconds, and then the
 * end of the stamp, its tag or the end of its line (`2026-12-06 20:18</b>`). More after the
 * minutes, `20:180` or `20:18xyz`, is no stamp. The seconds are group 6, so they are read
 * with the rest: `20:18:99` is no time.
 */
const LATEST_UPDATE =
  /Latest Update of Navigational Warnings:\s*<br\s*\/?>\s*(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?(?=[ \t]*(?:<|\r?\n|$))/;

/**
 * The oldest "Latest Update" a page read as complete may have. The stamp moves when a warning
 * is added or ends, and the Baltic NAVTEX areas go no week without one (plan §6.1).
 */
export const MAX_PAGE_AGE_MS = 7 * 24 * HOUR_MS;

/**
 * Why the page is not the whole list, or `undefined` when it is (plan §6.1):
 * the "Latest Update" stamp is there and reads as a time, and every area of the area list has its
 * block, under its own heading, with as many warnings as the list says.
 */
function completeness(
  html: string,
  listed: ListedArea[] | string,
  blocks: readonly AreaBlock[],
  nowMs: number
): string | undefined {
  // The stamp read as a time, not only its shape: one that is no date (`2026-02-30`) makes
  // the read incomplete as a missing one does, so it withdraws nothing (invariant 1).
  const stampMs = latestUpdateMs(html);
  if (stampMs === undefined) {
    return "the page has no Latest Update stamp that reads as a time";
  }
  const old = pageTooOld(stampMs, nowMs, MAX_PAGE_AGE_MS);
  if (old !== undefined) {
    return old;
  }
  if (typeof listed === "string") {
    return listed;
  }
  const byIndex = new Map<number, AreaBlock>();
  for (const block of blocks) {
    if (!byIndex.has(block.index)) {
      byIndex.set(block.index, block);
    }
  }
  for (const area of listed) {
    const block = byIndex.get(area.index);
    if (block === undefined || block.heading !== area.name) {
      return `the area ${area.name} was not found`;
    }
    if (block.warnings.length !== area.count) {
      return `${area.name} lists ${area.count} warnings and ${block.warnings.length} were read`;
    }
  }
  const indexes = new Set(listed.map((a) => a.index));
  const unlisted = blocks.find((b) => !indexes.has(b.index));
  return unlisted === undefined
    ? undefined
    : `the area ${unlisted.heading || "without a heading"} is not in the area list`;
}

function kindOf(authority: string): WarningKind {
  return authority === "BALTIC SEA NAV WARN" ? "subarea" : "coastal";
}

/** The most a December group of the year before, other than 31 December's, may lie from the
 *  page's own time, or a group of the year after may lie after it. */
const NEAR_MS = 31 * 24 * HOUR_MS;

/**
 * When the warning was issued. The page writes `DDHHMM UTC MON` with no year,
 * and the identifier's `yy` is the year (plan §5): the plugin's clock is not
 * asked, so a read made while the clock is behind does not date a warning to
 * the year before and end it at its cancel time of that year. Two cases need
 * the anchor, the page's own "Latest Update" time or else the clock. A warning
 * numbered in the new year can be issued in the last days of December, and its
 * group in the identifier's year would lie a year ahead: the year before is
 * taken on 31 December, and on an earlier day when that is within `NEAR_MS` of
 * the anchor, so a clock some weeks behind moves no other warning. The other
 * case is `issuedAndEnd`'s.
 */
function issueTime(
  group: DateTimeGroup,
  id: NavWarnIdentifier,
  anchorMs: number
): number | undefined {
  if (group.year !== undefined) {
    return dateTimeGroupMs(group, anchorMs, "before");
  }
  const named = dateTimeGroupIn(group, id.year);
  if (named === undefined) {
    return dateTimeGroupMs(group, anchorMs, "before");
  }
  const before = dateTimeGroupIn(group, id.year - 1);
  return before !== undefined &&
    named > anchorMs + SLACK_MS &&
    group.month === 12 &&
    (group.day === 31 || Math.abs(anchorMs - before) <= NEAR_MS)
    ? before
    : named;
}

/**
 * A warning's issue time and what its text says of its end. The time group can be later than
 * the number: `POLISH NAV WARN 342/26`, numbered by 19 December 2026, carries `210700 UTC DEC`,
 * the start of its first firing. One numbered in December for a firing in January then carries
 * `040700 UTC JAN` and ends `061500 UTC JAN`, neither with a year, and the identifier's year
 * would end it a year before the page lists it. So when an end has passed at the anchor, and the
 * year after the identifier's puts the group nearer the anchor and no more than `NEAR_MS` after
 * it, both are read in that year. A listed warning is then kept late, never ended early.
 */
function issuedAndEnd(
  group: DateTimeGroup | undefined,
  id: NavWarnIdentifier,
  text: string,
  anchorMs: number
): { issuedMs: number | undefined; end: TextEnd } {
  const issuedMs = group === undefined ? undefined : issueTime(group, id, anchorMs);
  const end = readTextEnd(text, id, issuedMs, anchorMs);
  const untilMs = parseIso(end.validUntil);
  if (
    group === undefined ||
    group.year !== undefined ||
    issuedMs === undefined ||
    untilMs === undefined ||
    untilMs >= anchorMs
  ) {
    return { issuedMs, end };
  }
  const next = dateTimeGroupIn(group, id.year + 1);
  return next === undefined ||
    next > anchorMs + NEAR_MS ||
    Math.abs(next - anchorMs) >= Math.abs(anchorMs - issuedMs)
    ? { issuedMs, end }
    : { issuedMs: next, end: readTextEnd(text, id, next, anchorMs) };
}

/** The page's "Latest Update" time, read as UTC: the page does not name its zone. */
export function latestUpdateMs(html: string): number | undefined {
  const m = LATEST_UPDATE.exec(html);
  if (m === null) {
    return undefined;
  }
  // parseIso keeps a year under 100 as written (Date.UTC reads 0050 as 1950) and
  // refuses a date or a time that is not one, seconds included (`20:18:99`).
  const [, year, month, day, hour, minute, second = "00"] = m;
  return parseIso(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
}

/**
 * One warning of the page as an observation, or the reason it cannot be one.
 * `anchorMs` is the page's own time, or the clock's when the page gives none.
 */
export function mapPageWarning(
  warning: PageWarning,
  area: string,
  link: string,
  descriptor: SourceDescriptor,
  anchorMs: number
): WarningObservation | string {
  const id = readIdentifier(warning.identifier);
  if (id === undefined) {
    return `"${warning.identifier}" is not a warning identifier`;
  }
  if (warning.text === "") {
    return `${warning.identifier} has no text`;
  }
  const group = readDateTimeGroups(warning.dtg)[0];
  const { issuedMs, end } = issuedAndEnd(group, id, warning.text, anchorMs);
  const location = locateText(warning.text, "en", descriptor.serviceArea);
  return {
    key: id.key,
    authority: id.authority,
    identifier: warning.identifier,
    kind: kindOf(id.authority),
    text: { en: warning.text },
    ...(issuedMs === undefined ? {} : { issued: toIso(issuedMs) }),
    ...(end.validUntil === undefined ? {} : { validUntil: end.validUntil }),
    cancels: end.cancels,
    geometry: location.geometry,
    ...(location.unlocatedReason === undefined
      ? {}
      : { unlocatedReason: location.unlocatedReason }),
    area,
    link
  };
}

/**
 * Each warning once: every distinct copy of it on the page, with the area index
 * of each, and the headings of every area it is listed under.
 */
interface Listed {
  readonly copies: { readonly warning: PageWarning; readonly index: number }[];
  readonly headings: string[];
}

/** Identifiers written differently (`030/26`, `30/26`) can name one warning: one key, one group. */
function groupOf(warning: PageWarning): string {
  return readIdentifier(warning.identifier)?.key ?? warning.identifier;
}

/** One string per copy: copies are the same when identifier, time group and text all are. */
function copyOf(w: PageWarning): string {
  return JSON.stringify([w.identifier, w.dtg, w.text]);
}

/** Groups the page's warnings by key in one pass: what each group has seen is kept in sets. */
function byWarning(blocks: readonly AreaBlock[]): Map<string, Listed> {
  const listed = new Map<string, Listed>();
  const seen = new Map<string, { copies: Set<string>; headings: Set<string> }>();
  // Copies of one warning share their identifier: each identifier is read once.
  const groups = new Map<string, string>();
  for (const block of blocks) {
    for (const warning of block.warnings) {
      const group = groups.get(warning.identifier) ?? groupOf(warning);
      groups.set(warning.identifier, group);
      const entry = listed.get(group) ?? { copies: [], headings: [] };
      const had = seen.get(group) ?? { copies: new Set<string>(), headings: new Set<string>() };
      listed.set(group, entry);
      seen.set(group, had);
      const copy = copyOf(warning);
      if (!had.copies.has(copy)) {
        had.copies.add(copy);
        entry.copies.push({ warning, index: block.index });
      }
      if (!had.headings.has(block.heading)) {
        had.headings.add(block.heading);
        entry.headings.push(block.heading);
      }
    }
  }
  return listed;
}

function failureOf(
  label: string,
  marker: string | undefined,
  unmapped: readonly string[]
): ReadFailure | undefined {
  if (marker !== undefined) {
    return { kind: "completenessMarker", detail: `${label}: ${marker}` };
  }
  return unmapped.length === 0
    ? undefined
    : {
        kind: "unmappedItems",
        detail: `${label}: ${unmapped.length} items not understood, first: ${unmapped[0] ?? ""}`
      };
}

function adapterFor(descriptor: SourceDescriptor, label: string): SourceAdapter {
  const page = SJOFARTSVERKET_PAGES[descriptor.id] ?? BASE;
  async function read(ctx: ReadContext): Promise<SourceRead> {
    const fetched = await fetchText(page, ctx, label);
    if (!fetched.ok) {
      return incomplete(descriptor.id, ctx.now(), fetched.failure);
    }
    const nowMs = ctx.now();
    // The page's own time dates its warnings, where it gives one, not the plugin's clock.
    const anchorMs = latestUpdateMs(fetched.body) ?? nowMs;
    const blocks = areaBlocks(fetched.body);
    const warnings: WarningObservation[] = [];
    const unmapped: string[] = [];
    for (const { copies, headings } of byWarning(blocks).values()) {
      // Every copy is read: one that cannot be makes the read incomplete, and
      // the first that can is the warning, whichever comes first on the page.
      let kept: WarningObservation | undefined;
      for (const { warning, index } of copies) {
        const link = `${page}#display-area-${index}`;
        const mapped = mapPageWarning(warning, headings.join(", "), link, descriptor, anchorMs);
        if (typeof mapped === "string") {
          unmapped.push(mapped);
        } else {
          kept ??= mapped;
        }
      }
      if (kept !== undefined) {
        warnings.push(kept);
      }
    }
    const marker = completeness(fetched.body, listedAreas(fetched.body), blocks, nowMs);
    for (const unread of blocks.flatMap((b) => b.unread)) {
      unmapped.push(unread);
    }
    const failure = failureOf(label, marker, unmapped);
    return failure === undefined
      ? { outcome: "complete", sourceId: descriptor.id, at: toIso(nowMs), warnings }
      : incomplete(descriptor.id, nowMs, failure, warnings);
  }
  return { descriptor, read };
}

export const sjofartsverketNavtex = adapterFor(SJOFARTSVERKET_NAVTEX, "the NAVTEX page");
export const sjofartsverketVhf = adapterFor(SJOFARTSVERKET_VHF, "the VHF page");
