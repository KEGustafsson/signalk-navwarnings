import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningKind,
  WarningObservation
} from "../foundation/model";
import { MINUTE_MS, toIso } from "../foundation/time";
import { dateTimeGroupMs, readDateTimeGroups } from "../text/dtg";
import { readIdentifier } from "../text/identifier";
import { locateText, readTextEnd } from "../text/warning-text";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText } from "./bounded-fetch";
import { decodeHtml, slices } from "./html";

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
  /** Paragraphs that are neither a warning nor the page's "no warnings" line. */
  readonly unread: number;
}

const WARNING =
  /^\s*(\d{6} UTC [A-Z]{3})\s*<br\s*\/?>\s*<b>([^<]*)<\/b>\s*<span style="white-space: pre-line">([^<]*)<\/span>\s*$/;
const NO_WARNINGS = "No current warnings in the area";

/** `<div id="display-area-1" ...><h5>Kattegat</h5><p>...</p>...</div>`. */
function areaBlocks(html: string): AreaBlock[] {
  return slices(html, '<div id="display-area-', "</div>").map(({ inner }) => {
    const index = /^(\d+)"/.exec(inner);
    const heading = slices(inner, "<h5>", "</h5>")[0];
    const warnings: PageWarning[] = [];
    let unread = 0;
    for (const p of slices(inner, "<p>", "</p>")) {
      const m = WARNING.exec(p.inner);
      if (m !== null) {
        warnings.push({
          dtg: m[1] ?? "",
          identifier: words(m[2] ?? ""),
          text: decodeHtml(m[3] ?? "")
            .replace(/\r\n?/g, "\n")
            .trim()
        });
      } else if (words(p.inner) !== NO_WARNINGS) {
        unread += 1;
      }
    }
    return {
      index: index === null ? -1 : Number(index[1]),
      heading: heading === undefined ? "" : words(heading.inner),
      warnings,
      unread
    };
  });
}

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
  if (
    !/Latest Update of Navigational Warnings:\s*<br\s*\/?>\s*\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(
      html
    )
  ) {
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

/** One warning of the page as an observation, or the reason it cannot be one. */
export function mapPageWarning(
  warning: PageWarning,
  area: string,
  link: string,
  descriptor: SourceDescriptor,
  nowMs: number
): WarningObservation | string {
  const id = readIdentifier(warning.identifier);
  if (id === undefined) {
    return `"${warning.identifier}" is not a warning identifier`;
  }
  if (warning.text === "") {
    return `${warning.identifier} has no text`;
  }
  const group = readDateTimeGroups(warning.dtg)[0];
  const issuedMs = group === undefined ? undefined : dateTimeGroupMs(group, nowMs, "before");
  const location = locateText(warning.text, "en", descriptor.serviceArea);
  const end = readTextEnd(warning.text, id, issuedMs ?? nowMs);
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

/** Each warning once, with the headings of every area it is listed under and the first one's index. */
interface Listed {
  readonly warning: PageWarning;
  readonly index: number;
  readonly headings: string[];
}

function byIdentifier(blocks: readonly AreaBlock[]): Map<string, Listed> {
  const listed = new Map<string, Listed>();
  for (const block of blocks) {
    for (const warning of block.warnings) {
      const seen = listed.get(warning.identifier);
      if (seen === undefined) {
        listed.set(warning.identifier, { warning, index: block.index, headings: [block.heading] });
      } else if (!seen.headings.includes(block.heading)) {
        seen.headings.push(block.heading);
      }
    }
  }
  return listed;
}

function failureOf(
  label: string,
  marker: string | undefined,
  unmapped: readonly string[],
  unread: number
): ReadFailure | undefined {
  if (marker !== undefined) {
    return { kind: "completenessMarker", detail: `${label}: ${marker}` };
  }
  if (unmapped.length === 0 && unread === 0) {
    return undefined;
  }
  const example = unmapped[0] ?? "a paragraph that is not a warning";
  return {
    kind: "unmappedItems",
    detail: `${label}: ${unmapped.length + unread} items not understood, first: ${example}`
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
    const blocks = areaBlocks(fetched.body);
    const byKey = new Map<string, WarningObservation>();
    const unmapped: string[] = [];
    for (const { warning, index, headings } of byIdentifier(blocks).values()) {
      const link = `${page}#display-area-${index}`;
      const mapped = mapPageWarning(warning, headings.join(", "), link, descriptor, nowMs);
      if (typeof mapped === "string") {
        unmapped.push(mapped);
      } else if (!byKey.has(mapped.key)) {
        byKey.set(mapped.key, mapped);
      }
    }
    const warnings = [...byKey.values()];
    const marker = completeness(fetched.body, listedAreas(fetched.body), blocks);
    const unread = blocks.reduce((n, b) => n + b.unread, 0);
    const failure = failureOf(label, marker, unmapped, unread);
    return failure === undefined
      ? { outcome: "complete", sourceId: descriptor.id, at: toIso(nowMs), warnings }
      : incomplete(descriptor.id, nowMs, failure, warnings);
  }
  return { descriptor, read };
}

export const sjofartsverketNavtex = adapterFor(SJOFARTSVERKET_NAVTEX, "the NAVTEX page");
export const sjofartsverketVhf = adapterFor(SJOFARTSVERKET_VHF, "the VHF page");
