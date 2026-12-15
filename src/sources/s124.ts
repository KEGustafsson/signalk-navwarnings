import { warningKey, type WarningKey } from "../foundation/key";
import type { BBox, Position, WarningShape } from "../foundation/geometry";
import type { WarningKind, WarningObservation } from "../foundation/model";
import { HOUR_MS, parseIso, toIso } from "../foundation/time";
import { circle } from "../text/shape";
import { sourceGeometry, type Located } from "./geojson";
import {
  childrenNamed,
  descendants,
  find,
  localName,
  parseXml,
  textAt,
  type XmlElement
} from "./xml";

/**
 * A reader for S-124 v2.0.0 datasets (plan §2.9): each `NavwarnPreamble` with its
 * `NavwarnPart`s is one warning. Geometry is in EPSG:4326 with latitude first, as
 * GML writes it. Field names were read from the Canadian Coast Guard trial on
 * 2026-12-12; `fixtures/ccg-s124/` holds that read.
 */

const NM_M = 1852;

/**
 * The entry of `table` named by a name read from a dataset, only when the table holds it itself:
 * `__proto__` or `constructor` in a dataset must not reach what every object inherits.
 */
function ownEntry<T>(table: Readonly<Record<string, T>>, name: string): T | undefined {
  return Object.hasOwn(table, name) ? table[name] : undefined;
}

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

/** `lat lon lat lon ...` as positions, longitude first; undefined when it does not read. */
function positions(list: string | undefined): Position[] | undefined {
  const n = (list ?? "").trim().split(/\s+/).map(Number);
  if (n.length < 2 || n.length % 2 !== 0 || n.some((v) => !Number.isFinite(v))) {
    return undefined;
  }
  const out: Position[] = [];
  for (let i = 0; i < n.length; i += 2) {
    out.push([n[i + 1] as number, n[i] as number]);
  }
  return out;
}

/** Only EPSG:4326, latitude first, is read; no srsName means the dataset's, which is that. */
function wgs84(el: XmlElement): boolean {
  const srs = el.attrs.srsName;
  return srs === undefined || /EPSG(?:\/0\/|::?)4326$/.test(srs);
}

/**
 * The positions of a `pos` or `posList`, which may name its own CRS: one that is not
 * EPSG:4326 is not read as latitude and longitude (invariant 4).
 */
function coords(el: XmlElement | undefined): Position[] | undefined {
  return el === undefined || !wgs84(el) ? undefined : positions(el.text);
}

/** Metres per unit of an S-100 radius. */
const UNIT_M: Readonly<Record<string, number>> = { NM: NM_M, m: 1, km: 1000 };

/** A `LinearRing` as positions, from its `posList` or its `pos` elements. */
function linearRing(linear: XmlElement): Position[] | undefined {
  const posList = find(linear, ["posList"]);
  if (posList !== undefined) {
    return coords(posList);
  }
  const pos = childrenNamed(linear, "pos");
  return pos.every(wgs84) ? positions(pos.map((p) => p.text).join(" ")) : undefined;
}

/** A `Ring` whose one curve member is a full `S100_CircleByCenterPoint`, as a closed ring. */
function circleRing(el: XmlElement): Position[] | undefined {
  const circles = descendants(el, "S100_CircleByCenterPoint");
  const c = circles[0];
  if (descendants(el, "curveMember").length !== 1 || circles.length !== 1 || c === undefined) {
    return undefined;
  }
  const centre = coords(find(c, ["pos"]))?.[0];
  const radius = find(c, ["radius"]);
  const metres = Number(radius?.text.trim()) * (ownEntry(UNIT_M, radius?.attrs.uom ?? "NM") ?? NaN);
  const angle = Math.abs(Number(textAt(c, "angularDistance") ?? "360"));
  return centre === undefined || !(metres > 0) || angle !== 360
    ? undefined
    : circle(centre, metres);
}

/** A ring: a position list, or curve members of which the only one read is a full circle. */
function ring(el: XmlElement | undefined): Position[] | undefined {
  if (el === undefined) {
    return undefined;
  }
  const linear = find(el, ["LinearRing"]);
  return linear === undefined ? circleRing(el) : linearRing(linear);
}

function point(body: XmlElement): WarningShape[] | undefined {
  const p = coords(find(body, ["pos"]))?.[0];
  return p === undefined ? undefined : [{ type: "Point", coordinates: p }];
}

function curve(body: XmlElement): WarningShape[] | undefined {
  const segments = childrenNamed(find(body, ["segments"]) ?? body, "LineStringSegment");
  const parts = segments.map((s) => coords(find(s, ["posList"])));
  if (segments.length === 0 || parts.some((p) => p === undefined)) {
    return undefined;
  }
  return [{ type: "LineString", coordinates: (parts as Position[][]).flat() }];
}

function surface(body: XmlElement): WarningShape[] | undefined {
  const patches = descendants(body, "PolygonPatch");
  const polygons = patches.map((patch) => {
    const rings = [ring(find(patch, ["exterior"])), ...childrenNamed(patch, "interior").map(ring)];
    return rings.some((r) => r === undefined) ? undefined : (rings as Position[][]);
  });
  if (patches.length === 0 || polygons.some((p) => p === undefined)) {
    return undefined;
  }
  return (polygons as Position[][][]).map((coordinates) => ({ type: "Polygon", coordinates }));
}

const READERS: Readonly<Record<string, (body: XmlElement) => WarningShape[] | undefined>> = {
  pointProperty: point,
  curveProperty: curve,
  surfaceProperty: surface
};

/** The shapes of one `geometry` element; undefined when any part does not read. */
function shapesOf(geometry: XmlElement): WarningShape[] | undefined {
  const shapes: WarningShape[] = [];
  for (const prop of geometry.children) {
    const body = prop.children[0];
    const reader = ownEntry(READERS, localName(prop.name));
    const read =
      body === undefined || reader === undefined || !wgs84(body) ? undefined : reader(body);
    if (read === undefined) {
      return undefined;
    }
    for (const shape of read) {
      shapes.push(shape);
    }
  }
  return shapes;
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

/**
 * The members of a dataset, and the members a preamble links to or that name it as header.
 * Indexed once, so reading a dataset takes time in proportion to its members.
 */
class Members {
  readonly all: readonly XmlElement[];
  private readonly byId: ReadonlyMap<string, XmlElement>;
  private readonly order: ReadonlyMap<XmlElement, number>;
  /** The parts by the preamble their header names. */
  private readonly byHeader = new Map<string, XmlElement[]>();

  constructor(root: XmlElement) {
    this.all = find(root, ["members"])?.children ?? [];
    this.byId = new Map(this.all.map((m) => [m.attrs["gml:id"] ?? "", m]));
    this.order = new Map(this.all.map((m, i) => [m, i]));
    for (const m of this.all.filter(isPart)) {
      const header = Members.href(find(m, ["header"]));
      // A part without a header belongs to no preamble by header, not to every one without an id.
      if (header === undefined) {
        continue;
      }
      const list = this.byHeader.get(header);
      if (list === undefined) {
        this.byHeader.set(header, [m]);
      } else {
        list.push(m);
      }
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
    for (const r of childrenNamed(preamble, "theReferences")) {
      const href = r.attrs["xlink:href"];
      const m = this.byId.get(Members.href(r) ?? "");
      if (m !== undefined) {
        out.push(m);
      } else if (href?.startsWith("#") === true) {
        return href;
      }
    }
    return out;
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

function locate(parts: readonly XmlElement[], serviceArea: BBox): Located {
  const geometries = parts.flatMap((p) => childrenNamed(p, "geometry"));
  if (geometries.length === 0) {
    return { geometry: [], unlocatedReason: "the source gives no geometry" };
  }
  const read = geometries.map(shapesOf);
  return sourceGeometry(read.every((s) => s !== undefined) ? read.flat() : undefined, serviceArea);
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
    unlocatedReason: located.unlocatedReason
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
  for (const preamble of members.all.filter((m) => localName(m.name) === "NavwarnPreamble")) {
    const w = warningOf(preamble, members, link, serviceArea, keyBy);
    if (typeof w === "string") {
      problems.push(w);
    } else {
      warnings.push(w);
    }
  }
  return { warnings, problems };
}

export function readS124(xml: string, link: string, serviceArea: BBox): S124Read {
  return readS124Dataset(parseXml(xml), link, serviceArea);
}
