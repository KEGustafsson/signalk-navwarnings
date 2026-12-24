import { warningKey, type WarningKey } from "../foundation/key";
import type { BBox } from "../foundation/geometry";
import type { WarningKind, WarningObservation } from "../foundation/model";
import { HOUR_MS, parseIso, toIso } from "../foundation/time";
import { locate, ownEntry } from "./s124-geometry";
import { childrenNamed, find, localName, parseXml, textAt, type XmlElement } from "./xml";

/**
 * A reader for S-124 v2.0.0 datasets (plan §2.9): each `NavwarnPreamble` with its
 * `NavwarnPart`s is one warning; `s124-geometry.ts` reads its shapes. Field names were read from
 * the Canadian Coast Guard trial on 2026-12-12; `fixtures/ccg-s124/` holds part of that read.
 */

/** ISO 639-2 codes S-124 uses, as the two-letter codes the model keys text by. */
const LANGS: Readonly<Record<string, string>> = { eng: "en", fra: "fr", fre: "fr" };

/**
 * A time as S-124 writes it, which may lack an offset. `end`: the latest instant it
 * can mean, read at UTC-12, so that a warning is never taken as ended before it
 * ends wherever it was written (invariant 1); a date alone is its whole day.
 * Otherwise read as UTC; such a time is only shown.
 */
export function s124Time(value: string | undefined, end: boolean): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const full = dateOnly ? `${value}T00:00:00` : value;
  const zoned = /(?:Z|[+-]\d{2}:\d{2})$/.test(full) ? full : `${full}Z`;
  const ms = parseIso(zoned);
  if (ms === undefined) {
    return undefined;
  }
  const hasOffset = zoned === full;
  const late = end ? (dateOnly ? 24 * HOUR_MS : 0) + (hasOffset ? 0 : 12 * HOUR_MS) : 0;
  return toIso(ms + late);
}

function kindOf(type: string | undefined): WarningKind {
  const t = (type ?? "").toLowerCase();
  if (t.includes("navarea")) {
    return "navarea";
  }
  if (t.includes("sub-area") || t.includes("subarea")) {
    return "subarea";
  }
  if (t.includes("coastal")) {
    return "coastal";
  }
  return t.includes("local") ? "local" : "other";
}

interface SeriesId {
  readonly key: WarningKey;
  readonly authority: string;
  readonly identifier: string;
  readonly kind: WarningKind;
}

/**
 * What a warning is known by. `agency`: the producing agency, then the series, as the
 * Canadian trial writes them. `series`: the series alone, for a service whose series are
 * national and whose agency field is left empty in some of its warnings and filled in others
 * (PING, plan §2.22): a key from the agency would change as the field does.
 */
export type S124KeyBy = "agency" | "series";

function seriesId(el: XmlElement | undefined, keyBy: S124KeyBy): SeriesId | string {
  return idOf(find(el, ["messageSeriesIdentifier"]), keyBy);
}

/** The identity one `messageSeriesIdentifier` gives. */
function idOf(m: XmlElement | undefined, keyBy: S124KeyBy): SeriesId | string {
  const number = Number(textAt(m, "warningNumber"));
  const year = Number(textAt(m, "year"));
  const series = textAt(m, "nameOfSeries");
  const authority = keyBy === "series" ? series : textAt(m, "agencyResponsibleForProduction");
  const key =
    authority === undefined
      ? undefined
      : keyBy === "series"
        ? warningKey({ authority, number, year })
        : warningKey({ authority, ...(series === undefined ? {} : { series }), number, year });
  if (authority === undefined || key === undefined) {
    return keyBy === "series"
      ? "a warning without a series, number or year"
      : "a warning without an agency, number or year";
  }
  const identifier =
    textAt(m, "interoperabilityIdentifier") ??
    (keyBy === "series"
      ? `${authority} ${number}/${year}`
      : `${authority} ${series ?? ""} ${number}/${year}`.replace(/\s+/g, " "));
  return { key, authority, identifier, kind: kindOf(textAt(m, "warningType")) };
}

/** Text by language: the title, then each part's information, in document order. */
function textsOf(preamble: XmlElement, parts: readonly XmlElement[]): Record<string, string> {
  const lines = new Map<string, string[]>();
  const add = (holder: XmlElement): void => {
    const lang = textAt(holder, "language") ?? "eng";
    const text = textAt(holder, "text");
    if (text !== undefined) {
      const code = ownEntry(LANGS, lang) ?? lang;
      const own = lines.get(code);
      if (own === undefined) {
        lines.set(code, [text]);
      } else {
        own.push(text);
      }
    }
  };
  childrenNamed(preamble, "navwarnTitle").forEach(add);
  for (const part of parts) {
    for (const info of childrenNamed(part, "warningInformation")) {
      childrenNamed(info, "information").forEach(add);
    }
    for (const ref of childrenNamed(part, "featureReference")) {
      const aton = textAt(ref, "atoNNumber");
      if (aton !== undefined) {
        for (const ls of lines.values()) {
          ls.push(aton);
        }
      }
    }
  }
  return Object.fromEntries([...lines].map(([code, ls]) => [code, ls.join("\n")]));
}

function locationName(el: XmlElement | undefined): string | undefined {
  const names = el === undefined ? [] : childrenNamed(el, "locationName");
  const en = names.find((n) => textAt(n, "language") === "eng") ?? names[0];
  return textAt(en, "text");
}

/** The latest of several end times, or undefined. */
function latest(times: readonly (string | undefined)[]): string | undefined {
  const ms = times.map(parseIso).filter((t): t is number => t !== undefined);
  return ms.length === 0 ? undefined : toIso(ms.reduce((a, b) => Math.max(a, b)));
}

function append<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list === undefined) {
    map.set(key, [value]);
  } else {
    list.push(value);
  }
}

/**
 * The members of a dataset, and the members a preamble links to or that name it as header.
 * Indexed once, so reading a dataset takes time in proportion to its members.
 */
class Members {
  readonly all: readonly XmlElement[];
  /** Whether one is a `NavwarnAreaAffected`. */
  readonly affected: boolean;
  /** The members of an id: more than one when a dataset gives it twice, and none is then lost. */
  private readonly byId = new Map<string, XmlElement[]>();
  private readonly order: ReadonlyMap<XmlElement, number>;
  /** The parts by the preamble their header names. */
  private readonly byHeader = new Map<string, XmlElement[]>();

  constructor(root: XmlElement) {
    this.all = find(root, ["members"])?.children ?? [];
    for (const m of this.all) {
      const id = m.attrs["gml:id"];
      // Nothing can refer to a member without an id, nor can a reference without a link name one.
      if (id !== undefined && id !== "") {
        append(this.byId, id, m);
      }
    }
    this.affected = this.all.some((m) => localName(m.name) === "NavwarnAreaAffected");
    this.order = new Map(this.all.map((m, i) => [m, i]));
    for (const m of this.all.filter(isPart)) {
      const header = Members.href(find(m, ["header"]));
      // A part without a header belongs to no preamble by header, not to every one without an id.
      if (header === undefined) {
        continue;
      }
      append(this.byHeader, header, m);
    }
  }

  private static href(el: XmlElement | undefined): string | undefined {
    return el?.attrs["xlink:href"]?.replace(/^#/, "");
  }

  /**
   * The members a preamble's `theReferences` name, or the first reference into the
   * dataset that names none: a warning read without a part it refers to would lose
   * that part's text and geometry with nothing said.
   */
  linked(preamble: XmlElement): XmlElement[] | string {
    const out: XmlElement[] = [];
    for (const [id, href] of Members.references(preamble)) {
      const named = this.byId.get(id);
      if (named !== undefined) {
        named.forEach((m) => out.push(m));
      } else if (href.startsWith("#")) {
        return href;
      }
    }
    return out;
  }

  /**
   * What a preamble refers to, each id once with its `xlink:href`: a dataset that gives many
   * members one id, and refers to it as often, would else be read many times over. Of `#id` and
   * `id` the first is kept, since it says that the dataset holds the member.
   */
  private static references(preamble: XmlElement): Map<string, string> {
    const found = new Map<string, string>();
    for (const r of childrenNamed(preamble, "theReferences")) {
      const id = Members.href(r);
      if (id !== undefined && !found.get(id)?.startsWith("#")) {
        found.set(id, r.attrs["xlink:href"] ?? "");
      }
    }
    return found;
  }

  /**
   * The parts that no preamble links to and whose header names none: what they say would be lost
   * with nothing said.
   */
  orphans(preambles: readonly XmlElement[]): XmlElement[] {
    const ids = new Set<string | undefined>(preambles.map((p) => p.attrs["gml:id"]));
    const named = new Set(preambles.flatMap((p) => [...Members.references(p).keys()]));
    const linked = new Set([...named].flatMap((id) => this.byId.get(id) ?? []));
    return this.all.filter((m) => {
      const header = Members.href(find(m, ["header"]));
      return isPart(m) && !linked.has(m) && (header === undefined || !ids.has(header));
    });
  }

  /** The parts linked or naming the preamble as header, in document order. */
  parts(preamble: XmlElement, linked: readonly XmlElement[]): XmlElement[] {
    const chosen = new Set(linked.filter(isPart));
    const id = preamble.attrs["gml:id"];
    for (const m of id === undefined ? [] : (this.byHeader.get(id) ?? [])) {
      chosen.add(m);
    }
    return [...chosen].sort((a, b) => (this.order.get(a) ?? 0) - (this.order.get(b) ?? 0));
  }
}

/**
 * What the dataset holds of its warnings' extent and is not drawn. A `NavwarnAreaAffected` has a
 * shape of its own; the one recorded (AVINAV TOULON 13/2026) lies 49 NM from its warning.
 */
const AFFECTED = "the source gives an area affected, which is not drawn";

/** `reason`, with the dataset's area affected named after it when there is one. */
function withAffected(members: Members, reason: string | undefined): string | undefined {
  return members.affected ? [reason, AFFECTED].filter((r) => r !== undefined).join("; ") : reason;
}

function isPart(m: XmlElement): boolean {
  return localName(m.name) === "NavwarnPart";
}

/**
 * The warnings each cancellation reference names. One reference may name several: AVINAV
 * CHERBOURG 130/2026 cancels 122, 48 and 58/2026 in one.
 */
function cancelsOf(linked: readonly XmlElement[], keyBy: S124KeyBy): WarningKey[] {
  return linked
    .filter((m) => localName(m.name) === "References")
    .filter((r) => /cancel/i.test(textAt(r, "referenceCategory") ?? ""))
    .flatMap((r) => childrenNamed(r, "messageSeriesIdentifier").map((m) => idOf(m, keyBy)))
    .filter((s): s is SeriesId => typeof s !== "string")
    .map((s) => s.key);
}

/** Issue, start and end. An end needs the preamble's cancellation date or an end in every part. */
function timesOf(preamble: XmlElement, parts: readonly XmlElement[]) {
  const starts = parts.map((p) =>
    s124Time(textAt(p, "fixedDateRange", "dateStart", "date"), false)
  );
  const cancellation = s124Time(textAt(preamble, "cancellationDate"), true);
  const ends = parts.map((p) => s124Time(textAt(p, "fixedDateRange", "dateEnd", "date"), true));
  const ended = cancellation !== undefined || ends.every(Boolean);
  return {
    issued: s124Time(textAt(preamble, "publicationTime"), false),
    validFrom: starts.filter(Boolean).sort()[0],
    validUntil: ended ? latest([cancellation, ...ends]) : undefined
  };
}

/** One preamble and its parts as a warning, or why it cannot be one. */
function warningOf(
  preamble: XmlElement,
  members: Members,
  link: string,
  serviceArea: BBox,
  keyBy: S124KeyBy
): WarningObservation | string {
  const id = seriesId(preamble, keyBy);
  if (typeof id === "string") {
    return id;
  }
  const linked = members.linked(preamble);
  if (typeof linked === "string") {
    return `${id.identifier} refers to ${linked}, which is not in the dataset`;
  }
  const parts = members.parts(preamble, linked);
  const text = textsOf(preamble, parts);
  if (Object.keys(text).length === 0) {
    return `${id.identifier} has no text`;
  }
  const located = locate(parts, serviceArea);
  const optional = {
    hazard: textAt(preamble, "navwarnTypeGeneral"),
    hazardDetail: parts
      .map((p) => textAt(p, "warningInformation", "navwarnTypeDetails"))
      .find(Boolean),
    ...timesOf(preamble, parts),
    area: locationName(find(preamble, ["generalArea"])),
    locality: locationName(find(preamble, ["locality"])),
    unlocatedReason: withAffected(members, located.unlocatedReason)
  };
  return {
    key: id.key,
    authority: id.authority,
    identifier: id.identifier,
    kind: id.kind,
    text,
    cancels: cancelsOf(linked, keyBy),
    geometry: located.geometry,
    link,
    ...Object.fromEntries(Object.entries(optional).filter(([, v]) => v !== undefined))
  };
}

/** The warnings of one dataset, and why it or one of its warnings cannot be read. */
export interface S124Read {
  readonly warnings: WarningObservation[];
  readonly problems: string[];
}

/**
 * The warnings of one parsed `Dataset` element, each with `link`, or the reason the dataset or
 * one of its warnings cannot be read. A warning whose geometry cannot be used is kept with its
 * text and the reason (invariant 4). The members' ids are the dataset's own: PING gives every
 * dataset of an exchange set the same `Warning_Cancellation` id.
 */
export function readS124Dataset(
  root: XmlElement,
  link: string,
  serviceArea: BBox,
  keyBy: S124KeyBy = "agency"
): S124Read {
  if (localName(root.name) !== "Dataset") {
    return { warnings: [], problems: [`the root element is ${root.name}, not an S-124 Dataset`] };
  }
  const members = new Members(root);
  const warnings: WarningObservation[] = [];
  const problems: string[] = [];
  const preambles = members.all.filter((m) => localName(m.name) === "NavwarnPreamble");
  for (const preamble of preambles) {
    const w = warningOf(preamble, members, link, serviceArea, keyBy);
    if (typeof w === "string") {
      problems.push(w);
    } else {
      warnings.push(w);
    }
  }
  // A dataset without a preamble gives no warning, which its reader says itself.
  for (const part of preambles.length === 0 ? [] : members.orphans(preambles)) {
    problems.push(`the part ${part.attrs["gml:id"] ?? "without an id"} belongs to no warning`);
  }
  return { warnings, problems };
}

export function readS124(xml: string, link: string, serviceArea: BBox): S124Read {
  return readS124Dataset(parseXml(xml), link, serviceArea);
}
