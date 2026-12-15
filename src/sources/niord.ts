import { warningKey } from "../foundation/key";
import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningKind,
  WarningObservation
} from "../foundation/model";
import { MINUTE_MS, normaliseIso, parseIso, toIso } from "../foundation/time";
import type { NavWarnIdentifier } from "../text/identifier";
import { locateText, readTextEnd } from "../text/warning-text";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText } from "./bounded-fetch";
import { geojsonShapes, isObject, sourceGeometry, type Json, type Located } from "./geojson";
import { htmlText } from "./html";

/**
 * The Niord public API at the Danish Maritime Authority's address (plan §2.1, §2.8): the
 * navigational and local warnings in force, as JSON with GeoJSON geometry. The Danish
 * Emergency Management Agency publishes them, under CC BY 4.0.
 * Field names as read on 2026-12-07; `fixtures/niord/` holds that read.
 */
export const NIORD: SourceDescriptor = {
  id: "niord-dk",
  name: "Niord (Denmark)",
  area: "Danish waters: navigational and local warnings; firing exercises not read",
  serviceArea: [3, 54, 16, 58.5],
  attribution: "Danish Emergency Management Agency (Beredskabsstyrelsen)",
  licence: "CC BY 4.0",
  licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
  region: "baltic",
  defaultIntervalMs: 15 * MINUTE_MS
};

const BASE = "https://niord.dma.dk/rest/public/v1";
export const NIORD_URL = `${BASE}/messages?mainType=NW&lang=en&dateFormat=ISO_8601`;
/** A list longer than this reads as incomplete. The read of 2026-12-07 had 35. */
const MAX_MESSAGES = 2000;

/** The authority as a Danish warning names itself on NAVTEX: `DANISH NAV WARN 473/26`. */
export const DANISH_NAV_WARN = "DANISH NAV WARN";

interface Series {
  /** `shortId` as the series writes it: number, two-digit year. */
  readonly shortId: RegExp;
  readonly series?: string;
}

/**
 * The series read. `dma-nw` warnings are the ones broadcast as `DANISH NAV
 * WARN nnn/yy`, so they share that key with the Sjöfartsverket page (§6.2);
 * local warnings are numbered on their own and get the series `LOCAL`.
 */
const SERIES: ReadonlyMap<string, Series> = new Map([
  ["dma-nw", { shortId: /^NW-(\d{1,4})-(\d{2})$/ }],
  ["dma-nw-local", { shortId: /^Local Warning-(\d{1,4})-(\d{2})$/, series: "LOCAL" }]
]);

/** Firing exercises carry no number, so they cannot be keyed; they are not read (§2.8). */
const SKIPPED = new Set(["dma-fe"]);

/** The first key that is listed a second time, found in one pass. */
function firstRepeat(keys: readonly string[]): string | undefined {
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) {
      return key;
    }
    seen.add(key);
  }
  return undefined;
}

function words(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** The entry of `descs` in `lang`, or the first. */
function desc(item: unknown, lang = "en"): Json | undefined {
  const descs = isObject(item) ? list(item.descs).filter(isObject) : [];
  return descs.find((d) => d.lang === lang) ?? descs[0];
}

function kindOf(type: unknown): WarningKind {
  switch (type) {
    case "COASTAL_WARNING":
      return "coastal";
    case "LOCAL_WARNING":
      return "local";
    case "SUBAREA_WARNING":
      return "subarea";
    case "NAVAREA_WARNING":
      return "navarea";
    default:
      return "other";
  }
}

/** The languages the message has text in, in the order the source gives them. */
function languages(message: Json): string[] {
  const langs = [message, ...list(message.parts)].flatMap((item) =>
    isObject(item) ? list(item.descs).filter(isObject) : []
  );
  return [...new Set(langs.map((d) => d.lang).filter((l): l is string => typeof l === "string"))];
}

/**
 * The text in one language: the title, then each part's subject, unless the
 * source hides it, and its details as text. The details are HTML; `htmlText`
 * keeps their words and line breaks and drops the markup.
 */
function textIn(message: Json, lang: string): string | undefined {
  const lines: string[] = [];
  const title = words(desc(message, lang)?.title);
  if (title !== undefined) {
    lines.push(title);
  }
  for (const part of list(message.parts).filter(isObject)) {
    const d = desc(part, lang);
    if (d === undefined || d.lang !== lang) {
      continue;
    }
    const subject = part.hideSubject === true ? undefined : words(d.subject);
    const details = typeof d.details === "string" ? htmlText(d.details) : "";
    const block = [subject, details].filter((s) => s !== undefined && s !== "").join("\n");
    if (block !== "") {
      lines.push(block);
    }
  }
  return lines.length > 0 ? lines.join("\n\n") : undefined;
}

function textOf(message: Json): Record<string, string> {
  const text: Record<string, string> = {};
  for (const lang of languages(message)) {
    const value = textIn(message, lang);
    if (value !== undefined) {
      text[lang] = value;
    }
  }
  return text;
}

/** `Denmark, Kattegat`: the message's first area with the areas it lies in, outermost first. */
function areaOf(message: Json): string | undefined {
  const names: string[] = [];
  let area: unknown = list(message.areas)[0];
  for (let depth = 0; isObject(area) && depth < 10; depth += 1) {
    const name = words(desc(area)?.name);
    if (name !== undefined) {
      names.unshift(name);
    }
    area = area.parent;
  }
  return names.length > 0 ? names.join(", ") : undefined;
}

/** The first category's parent, `Light buoy`, as the hazard, and the category, `Light buoy unlit`, as its detail. */
function hazardOf(message: Json): Pick<WarningObservation, "hazard" | "hazardDetail"> {
  const category = list(message.categories)[0];
  const name = words(desc(category)?.name);
  const parent = isObject(category) ? words(desc(category.parent)?.name) : undefined;
  if (parent === undefined) {
    return name === undefined ? {} : { hazard: name };
  }
  return name === undefined ? { hazard: parent } : { hazard: parent, hazardDetail: name };
}

/**
 * The shapes of every feature of every part, or the reason they are not used.
 * A part whose geometry cannot be read leaves the warning unlocated rather
 * than shown by its other parts alone (invariant 4). A buffer around a shape
 * is stated, since the shape drawn is smaller than the area the source means.
 */
function sourceLocation(message: Json): Located | undefined {
  const geometries = list(message.parts)
    .filter(isObject)
    .map((part) => part.geometry)
    .filter((g) => g !== undefined && g !== null);
  if (geometries.length === 0) {
    return undefined;
  }
  // A collection without a feature list is unreadable, not empty: dropping it
  // would show the warning by its other parts alone.
  const features = geometries.flatMap((g) =>
    isObject(g) && g.type === "FeatureCollection" && Array.isArray(g.features)
      ? (g.features as unknown[])
      : [undefined]
  );
  const shapes = features.map((f) => (isObject(f) ? geojsonShapes(f.geometry) : undefined));
  const read = shapes.every((s) => s !== undefined) ? shapes.flat() : undefined;
  const located = sourceGeometry(read, NIORD.serviceArea);
  const buffered = features.some(
    (f) =>
      isObject(f) &&
      isObject(f.properties) &&
      Object.keys(f.properties).some((k) => /^buffer/i.test(k))
  );
  if (!buffered || located.geometry.length === 0) {
    return located;
  }
  return {
    ...located,
    unlocatedReason: "the source gives a buffer around its geometry, which is not drawn"
  };
}

interface Identity {
  readonly shortId: string;
  readonly id: NavWarnIdentifier;
}

/** The message's identity, `null` for a series that is not read, or the reason it has none. */
function identify(message: Json): Identity | null | string {
  const seriesId = isObject(message.messageSeries) ? message.messageSeries.seriesId : undefined;
  const name = `message ${String(message.id)}`;
  if (typeof seriesId === "string" && SKIPPED.has(seriesId)) {
    return null;
  }
  const series = typeof seriesId === "string" ? SERIES.get(seriesId) : undefined;
  if (series === undefined) {
    return `${name} is in the series ${String(seriesId)}, which is not read`;
  }
  if (message.mainType !== "NW" || message.status !== "PUBLISHED") {
    return `${name} is ${String(message.mainType)} ${String(message.status)}, not a published warning`;
  }
  const shortId = words(message.shortId);
  const m = shortId === undefined ? null : series.shortId.exec(shortId);
  if (shortId === undefined || m === null) {
    return `${name} has no identifier`;
  }
  const number = Number(m[1]);
  if (message.number !== number) {
    return `${shortId} disagrees with its number field`;
  }
  const id = {
    authority: DANISH_NAV_WARN,
    ...(series.series === undefined ? {} : { series: series.series }),
    number,
    year: 2000 + Number(m[2])
  };
  const key = warningKey(id);
  return key === undefined ? `${shortId} has no usable number` : { shortId, id: { ...id, key } };
}

/** The later of the end the text states and the end of the message's publication. */
function endOf(message: Json, text: string, id: NavWarnIdentifier, nowMs: number) {
  const issued = normaliseIso(message.publishDateFrom);
  const end = readTextEnd(text, id, parseIso(issued), nowMs);
  const ends = [end.validUntil, normaliseIso(message.publishDateTo)]
    .map(parseIso)
    .filter((ms): ms is number => ms !== undefined);
  return {
    cancels: end.cancels,
    ...(issued === undefined ? {} : { issued }),
    ...(ends.length === 0 ? {} : { validUntil: toIso(ends.reduce((a, b) => Math.max(a, b))) })
  };
}

/** One message as an observation, `null` for a series that is not read, or the reason it cannot be one. */
export function mapMessage(message: unknown, nowMs: number): WarningObservation | null | string {
  if (!isObject(message)) {
    return "a message is not an object";
  }
  const identity = identify(message);
  if (identity === null || typeof identity === "string") {
    return identity;
  }
  const text = textOf(message);
  const lang = text.en === undefined ? Object.keys(text)[0] : "en";
  const main = lang === undefined ? undefined : text[lang];
  if (lang === undefined || main === undefined) {
    return `${identity.shortId} has no text`;
  }
  const location = sourceLocation(message) ?? locateText(main, lang, NIORD.serviceArea);
  const optional = {
    area: areaOf(message),
    locality: words(desc(message)?.vicinity),
    unlocatedReason: location.unlocatedReason
  };
  return {
    key: identity.id.key,
    authority: DANISH_NAV_WARN,
    identifier: identity.shortId,
    kind: kindOf(message.type),
    ...hazardOf(message),
    text,
    ...endOf(message, main, identity.id, nowMs),
    geometry: location.geometry,
    link: `${BASE}/message/${encodeURIComponent(String(message.id))}?lang=en`,
    ...Object.fromEntries(Object.entries(optional).filter(([, v]) => v !== undefined))
  };
}

/** Why the list is not the whole list, or `undefined`; and the warnings read from it. */
function readList(
  body: unknown,
  nowMs: number
): { warnings: WarningObservation[]; failure?: ReadFailure } {
  if (!Array.isArray(body)) {
    return { warnings: [], failure: { kind: "parse", detail: "the Niord answer is not a list" } };
  }
  const messages = body as unknown[];
  const warnings: WarningObservation[] = [];
  const unmapped: string[] = [];
  for (const message of messages) {
    const mapped = mapMessage(message, nowMs);
    if (typeof mapped === "string") {
      unmapped.push(mapped);
    } else if (mapped !== null) {
      warnings.push(mapped);
    }
  }
  const marker = (detail: string) => ({
    warnings,
    failure: { kind: "completenessMarker" as const, detail }
  });
  if (messages.length > MAX_MESSAGES) {
    return marker(`the Niord list has ${messages.length} messages, more than ${MAX_MESSAGES}`);
  }
  const ids = messages.map((m) => (isObject(m) ? m.id : undefined));
  if (new Set(ids).size !== ids.length) {
    return marker("a Niord message was listed twice");
  }
  const twice = firstRepeat(warnings.map((w) => w.key));
  if (twice !== undefined) {
    return marker(`two Niord messages have the key ${twice}`);
  }
  if (unmapped.length > 0) {
    return {
      warnings,
      failure: {
        kind: "unmappedItems",
        detail: `${unmapped.length} Niord messages not understood, first: ${unmapped[0]}`
      }
    };
  }
  return { warnings };
}

async function read(ctx: ReadContext): Promise<SourceRead> {
  const fetched = await fetchText(NIORD_URL, ctx, "Niord");
  if (!fetched.ok) {
    return incomplete(NIORD.id, ctx.now(), fetched.failure);
  }
  let body: unknown;
  try {
    body = JSON.parse(fetched.body);
  } catch {
    return incomplete(NIORD.id, ctx.now(), {
      kind: "parse",
      detail: "the Niord answer is not JSON"
    });
  }
  const { warnings, failure } = readList(body, ctx.now());
  return failure === undefined
    ? { outcome: "complete", sourceId: NIORD.id, at: toIso(ctx.now()), warnings }
    : incomplete(NIORD.id, ctx.now(), failure, warnings);
}

export const niord: SourceAdapter = { descriptor: NIORD, read };
