import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningKind,
  WarningObservation
} from "../foundation/model";
import { MINUTE_MS, toIso } from "../foundation/time";
import {
  dateTimeGroupIn,
  dateTimeGroupMs,
  readDateTimeGroups,
  SLACK_MS,
  type DateTimeGroup
} from "../text/dtg";
import { readIdentifier, type NavWarnIdentifier } from "../text/identifier";
import { locateText, readTextEnd } from "../text/warning-text";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText } from "./bounded-fetch";
import { decodeHtml, elements, slices, type Slice } from "./html";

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
  defaultIntervalMs: 30 * MINUTE_MS
};

export const SJOFARTSVERKET_PAGES = {
  [SJOFARTSVERKET_NAVTEX.id]: `${BASE}/Navtex`,
  [SJOFARTSVERKET_VHF.id]: `${BASE}/VHF`
} as const;

/** Each page's own heading, as on 2026-12-06: an answer without it is not that page. */
const HEADINGS: Readonly<Record<string, string>> = {
  [SJOFARTSVERKET_NAVTEX.id]: "NAVTEX warnings in force",
  [SJOFARTSVERKET_VHF.id]: "Swedish navigational warnings in force"
};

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
  const text = words(html.replace(/<[^>]*>/g, " "));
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
        warnings.push({
          dtg: m[1] ?? "",
          identifier: words(m[2] ?? ""),
          text: decodeHtml(m[3] ?? "")
            .replace(/\r\n?/g, "\n")
            .trim()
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
 * Why the answer is not the page asked for, or `undefined` when it is: another
 * page, such as the VHF list at the NAVTEX address, would withdraw this page's
 * warnings and file its own under this source. Nothing of such an answer is used.
 */
function notThePage(html: string, heading: string | undefined): string | undefined {
  const own = elements(html, "h1")[0];
  const read = own === undefined ? undefined : words(own.inner);
  if (heading === undefined || read === heading) {
    return undefined;
  }
  return read === undefined
    ? `the page has no heading "${heading}"`
    : `the page is headed "${read}", not "${heading}"`;
}

const LATEST_UPDATE =
  /Latest Update of Navigational Warnings:\s*<br\s*\/?>\s*(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/;

/**
 * Why the page is not the whole list, or `undefined` when it is (plan §6.1):
 * the "Latest Update" stamp is there, and every area of the area list has its
 * block, under its own heading, with as many warnings as the list says.
 */
function completeness(
  html: string,
  listed: ListedArea[] | string,
  blocks: readonly AreaBlock[]
): string | undefined {
  if (!LATEST_UPDATE.test(html)) {
    return "the page has no Latest Update stamp";
  }
  if (typeof listed === "string") {
    return listed;
  }
  for (const area of listed) {
    const block = blocks.find((b) => b.index === area.index);
    if (block === undefined || block.heading !== area.name) {
      return `the area ${area.name} was not found`;
    }
    if (block.warnings.length !== area.count) {
      return `${area.name} lists ${area.count} warnings and ${block.warnings.length} were read`;
    }
  }
  const unlisted = blocks.find((b) => !listed.some((a) => a.index === b.index));
  return unlisted === undefined
    ? undefined
    : `the area ${unlisted.heading || "without a heading"} is not in the area list`;
}

function kindOf(authority: string): WarningKind {
  return authority === "BALTIC SEA NAV WARN" ? "subarea" : "coastal";
}

/**
 * When the warning was issued. The page writes `DDHHMM UTC MON` with no year,
 * and the identifier's `yy` is the year (plan §5): the plugin's clock is not
 * asked, so a read made while the clock is behind does not date a warning to
 * the year before and end it at its cancel time of that year. One case needs
 * the anchor, the page's own "Latest Update" time or else the clock: a warning
 * numbered in the new year can be issued late on 31 December UTC, and its group
 * in the identifier's year would lie a year ahead.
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
  const newYearsEve = group.month === 12 && group.day === 31;
  return newYearsEve && named > anchorMs + SLACK_MS
    ? (dateTimeGroupIn(group, id.year - 1) ?? named)
    : named;
}

/** The page's "Latest Update" time, read as UTC: the page does not name its zone. */
export function latestUpdateMs(html: string): number | undefined {
  const m = LATEST_UPDATE.exec(html);
  if (m === null) {
    return undefined;
  }
  const [year, month, day, hour, minute] = m.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number
  ];
  const ms = Date.UTC(year, month - 1, day, hour, minute);
  const d = new Date(ms);
  return d.getUTCMonth() === month - 1 && d.getUTCDate() === day && hour <= 23 && minute <= 59
    ? ms
    : undefined;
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
  const issuedMs = group === undefined ? undefined : issueTime(group, id, anchorMs);
  const location = locateText(warning.text, "en", descriptor.serviceArea);
  const end = readTextEnd(warning.text, id, issuedMs, anchorMs);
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

function sameCopy(a: PageWarning, b: PageWarning): boolean {
  return a.identifier === b.identifier && a.dtg === b.dtg && a.text === b.text;
}

function byWarning(blocks: readonly AreaBlock[]): Map<string, Listed> {
  const listed = new Map<string, Listed>();
  for (const block of blocks) {
    for (const warning of block.warnings) {
      const group = groupOf(warning);
      const seen = listed.get(group);
      if (seen === undefined) {
        listed.set(group, { copies: [{ warning, index: block.index }], headings: [block.heading] });
        continue;
      }
      if (!seen.copies.some((c) => sameCopy(c.warning, warning))) {
        seen.copies.push({ warning, index: block.index });
      }
      if (!seen.headings.includes(block.heading)) {
        seen.headings.push(block.heading);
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
    const other = notThePage(fetched.body, HEADINGS[descriptor.id]);
    if (other !== undefined) {
      return incomplete(descriptor.id, nowMs, {
        kind: "completenessMarker",
        detail: `${label}: ${other}`
      });
    }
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
    const marker = completeness(fetched.body, listedAreas(fetched.body), blocks);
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
