import { shapeBoxes } from "../foundation/distance";
import {
  shapePositions,
  type BBox,
  type Position,
  type WarningShape
} from "../foundation/geometry";
import { PLUGIN_ID } from "../foundation/ids";
import { keyCitation, type WarningKey } from "../foundation/key";
import type {
  NavWarning,
  ReportedGeometry,
  SourceCoverage,
  SourceState,
  WarningKind,
  WarningReport,
  WarningsAnswer
} from "../foundation/model";
import type { IsoTime } from "../foundation/time";

/** The Signal K resource types the warnings are published as (plan §7.1). */
export type WarningResourceType = "notes" | "regions";

export const WARNING_RESOURCE_TYPES: readonly WarningResourceType[] = ["notes", "regions"];

/**
 * The most notes one line gets. Each note carries the warning's text, so a
 * line of many positions would otherwise make the resources, and every
 * comparison of them, grow with the number of positions (plan §10).
 */
export const MAX_LINE_NOTES = 25;

/** Where the shape on the chart comes from (invariant 4). */
export type ShapeOrigin =
  | { readonly from: "source"; readonly sourceId: string }
  | {
      readonly from: "parsed";
      readonly sourceId: string;
      /** Language and offsets into that source's text of the warning. */
      readonly lang: string;
      readonly start: number;
      readonly end: number;
      /** The stretch of text the position was read from, when the report still has it. */
      readonly text?: string;
    };

/** One source's part in a published warning (invariants 2 and 6). */
export interface ResourceSource {
  readonly sourceId: string;
  readonly name: string;
  readonly attribution: string;
  readonly licence: string;
  readonly licenceUrl: string;
  /** Where the warning can be read at the source. */
  readonly link: string;
  /** `unknown`: the source has no coverage entry. */
  readonly state: SourceState | "unknown";
  readonly reason?: string;
  /** When a complete read of the source first lacked the warning. */
  readonly withdrawnAt?: IsoTime;
}

/** The warning as its sources state it, carried by every resource made from it (invariant 5). */
export interface WarningDetails {
  readonly key: WarningKey;
  readonly authority: string;
  readonly identifier: string;
  readonly kind: WarningKind;
  readonly hazard?: string;
  readonly hazardDetail?: string;
  /** Verbatim, by language. */
  readonly text: Readonly<Record<string, string>>;
  readonly issued?: IsoTime;
  readonly validFrom?: IsoTime;
  readonly validUntil?: IsoTime;
  readonly area?: string;
  readonly locality?: string;
  /** The shape this resource shows or marks a position of. The shape itself is the note's
   *  position or the region's feature; a line's positions are at `restPath`. */
  readonly shapeType: WarningShape["type"];
  /** How many positions the shape has. */
  readonly positions: number;
  /** On a note for a line: the number of the position it stands at. */
  readonly marks?: number;
  /** The plugin's REST path of the whole warning, with every shape and report. */
  readonly restPath: string;
  readonly origin: ShapeOrigin;
  /** Why a shape that a source gave for this warning is not published. */
  readonly unlocatedReason?: string;
  readonly sources: readonly ResourceSource[];
  /** Not a substitute for the official broadcasts. */
  readonly notice: string;
}

interface Stamp {
  /** When a source last listed the warning. */
  readonly timestamp: IsoTime;
  readonly $source: string;
}

/** The description is HTML with every character of the text escaped. */
export interface NoteValue extends Stamp {
  readonly name: string;
  readonly description: string;
  readonly mimeType: "text/html";
  readonly url: string;
  readonly position: { readonly latitude: number; readonly longitude: number };
  readonly properties: { readonly readOnly: true; readonly navWarning: WarningDetails };
}

/** The description is plain text. */
export interface RegionValue extends Stamp {
  readonly name: string;
  readonly description: string;
  readonly feature: {
    readonly type: "Feature";
    readonly id: string;
    readonly geometry: { readonly type: "Polygon"; readonly coordinates: number[][][] };
    readonly properties: { readonly readOnly: true; readonly navWarning: WarningDetails };
  };
}

export interface WarningResource {
  readonly type: WarningResourceType;
  /** The warning key, the number of the shape and, for a line, of the position. */
  readonly id: string;
  /** The warning key and the number of the shape: the notes of one line share it. */
  readonly shapeId: string;
  /** The boxes around the whole shape, two where it crosses the antimeridian, also for a note
   *  that marks one position of a line. */
  readonly boxes: readonly BBox[];
  readonly value: NoteValue | RegionValue;
}

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;"
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

/** Paragraphs of lines. */
type Paragraphs = readonly (readonly string[])[];

function asPlainText(paragraphs: Paragraphs): string {
  return paragraphs.map((lines) => lines.join("\n")).join("\n\n");
}

function asHtml(paragraphs: Paragraphs): string {
  return paragraphs.map((lines) => `<p>${lines.map(escapeHtml).join("<br>")}</p>`).join("");
}

/** English first, then the other languages in order. */
function texts(text: Readonly<Record<string, string>>): string[] {
  const langs = Object.keys(text).sort();
  const ordered = langs.includes("en") ? ["en", ...langs.filter((l) => l !== "en")] : langs;
  return ordered.flatMap((lang) => {
    const t = text[lang];
    return t === undefined ? [] : [t];
  });
}

function origin(warning: NavWarning, geometry: ReportedGeometry): ShapeOrigin {
  if (geometry.provenance === "source") {
    return { from: "source", sourceId: geometry.sourceId };
  }
  const { lang, start, end } = geometry.span;
  const report = warning.reports.find((r) => r.sourceId === geometry.sourceId);
  const text = report?.observation.text[lang]?.slice(start, end);
  return {
    from: "parsed",
    sourceId: geometry.sourceId,
    lang,
    start,
    end,
    ...(text === undefined || text === "" ? {} : { text })
  };
}

function resourceSource(
  report: WarningReport,
  coverage: readonly SourceCoverage[]
): ResourceSource {
  const entry = coverage.find((c) => c.sourceId === report.sourceId);
  return {
    sourceId: report.sourceId,
    name: entry?.name ?? report.sourceId,
    attribution: report.attribution,
    licence: report.licence,
    licenceUrl: report.licenceUrl,
    link: report.observation.link,
    state: entry?.state ?? "unknown",
    ...(entry?.reason === undefined ? {} : { reason: entry.reason }),
    ...(report.withdrawnAt === undefined ? {} : { withdrawnAt: report.withdrawnAt })
  };
}

function details(
  warning: NavWarning,
  geometry: ReportedGeometry,
  answer: WarningsAnswer,
  marks: number | undefined
): WarningDetails {
  const optional = {
    hazard: warning.hazard,
    hazardDetail: warning.hazardDetail,
    issued: warning.issued,
    validFrom: warning.validFrom,
    validUntil: warning.validUntil,
    area: warning.area,
    locality: warning.locality,
    unlocatedReason: warning.unlocatedReason,
    marks
  };
  return {
    key: warning.key,
    authority: warning.authority,
    identifier: warning.identifier,
    kind: warning.kind,
    text: { ...warning.text },
    shapeType: geometry.shape.type,
    positions: shapePositions(geometry.shape).length,
    restPath: `/plugins/${PLUGIN_ID}/v1/warnings/${warning.key}`,
    origin: origin(warning, geometry),
    sources: warning.reports.map((r) => resourceSource(r, answer.coverage)),
    notice: answer.notice,
    ...Object.fromEntries(Object.entries(optional).filter(([, v]) => v !== undefined))
  };
}

function originLine(d: WarningDetails): string {
  const name = d.sources.find((s) => s.sourceId === d.origin.sourceId)?.name ?? d.origin.sourceId;
  if (d.origin.from === "source") {
    return `Position as given by ${name}.`;
  }
  const from = d.origin.text === undefined ? "the text" : `"${d.origin.text}" in the text`;
  return `Position read by this plugin from ${from} of ${name}. Check it against the text.`;
}

function sourceLines(s: ResourceSource): string[] {
  const lines = [`Source: ${s.attribution}. ${s.licence}, ${s.licenceUrl}`, s.link];
  if (s.withdrawnAt !== undefined) {
    lines.push(`${s.name} has not listed this warning since ${s.withdrawnAt}.`);
  }
  if (s.state === "unknown") {
    lines.push(`The state of ${s.name} is not known. This warning may be out of date.`);
  } else if (s.state !== "current") {
    const reason = s.reason ?? "no reason given";
    lines.push(`${s.name} is ${s.state} (${reason}). This warning may be out of date.`);
  }
  return lines;
}

function lineLines(d: WarningDetails): string[] {
  if (d.shapeType !== "LineString" || d.marks === undefined) {
    return [];
  }
  const noted = Math.min(d.positions, MAX_LINE_NOTES);
  return [
    `The warning gives a line of ${d.positions} positions. ` +
      `This note marks position ${d.marks}; the line itself is not drawn.`,
    ...(noted < d.positions
      ? [`Notes mark ${noted} of the positions, the two ends among them.`]
      : []),
    `Every position of the line is at ${d.restPath}.`
  ];
}

function paragraphs(d: WarningDetails): Paragraphs {
  const facts = [
    `${d.authority}, ${d.identifier}.`,
    ...(d.issued === undefined ? [] : [`Issued ${d.issued}.`]),
    ...(d.validFrom === undefined ? [] : [`In force from ${d.validFrom}.`]),
    ...(d.validUntil === undefined ? [] : [`In force until ${d.validUntil}.`]),
    originLine(d),
    ...lineLines(d),
    ...(d.unlocatedReason === undefined
      ? []
      : [`Part of this warning is not on the chart: ${d.unlocatedReason}.`])
  ];
  return [
    ...texts(d.text).map((t) => t.split(/\r?\n/)),
    facts,
    ...d.sources.map(sourceLines),
    [d.notice]
  ];
}

/** The authority with the series, number and year, e.g. `Traficom LC 660/2026`. The
 *  identifier as the source writes it is in the description and in `navWarning`. */
function name(warning: NavWarning): string {
  return `${warning.authority} ${keyCitation(warning.key)}`;
}

/** The latest time any source listed the warning. */
function lastSeen(warning: NavWarning): IsoTime {
  return warning.reports.reduce((latest, r) => (r.lastSeen > latest ? r.lastSeen : latest), "");
}

function link(warning: NavWarning, geometry: ReportedGeometry): string {
  const report =
    warning.reports.find((r) => r.sourceId === geometry.sourceId) ?? warning.reports[0];
  return report?.observation.link ?? "";
}

function note(
  warning: NavWarning,
  geometry: ReportedGeometry,
  at: Position,
  d: WarningDetails
): NoteValue {
  return {
    name: name(warning),
    description: asHtml(paragraphs(d)),
    mimeType: "text/html",
    url: link(warning, geometry),
    position: { latitude: at[1], longitude: at[0] },
    properties: { readOnly: true, navWarning: d },
    timestamp: lastSeen(warning),
    $source: PLUGIN_ID
  };
}

function region(
  warning: NavWarning,
  id: string,
  rings: readonly (readonly Position[])[],
  d: WarningDetails
): RegionValue {
  return {
    name: name(warning),
    description: asPlainText(paragraphs(d)),
    feature: {
      type: "Feature",
      id,
      geometry: {
        type: "Polygon",
        coordinates: rings.map((ring) => ring.map((p) => [p[0], p[1]]))
      },
      properties: { readOnly: true, navWarning: d }
    },
    timestamp: lastSeen(warning),
    $source: PLUGIN_ID
  };
}

/**
 * The positions of a line that get a note, by index: every one up to
 * `MAX_LINE_NOTES`, else that many spread along the line, both ends among
 * them. Each is a position the source gave; none is made up.
 */
export function notedPositions(count: number): number[] {
  if (count <= MAX_LINE_NOTES) {
    return Array.from({ length: count }, (_, i) => i);
  }
  const step = (count - 1) / (MAX_LINE_NOTES - 1);
  return Array.from({ length: MAX_LINE_NOTES }, (_, i) => Math.round(i * step));
}

function shapeResources(
  warning: NavWarning,
  geometry: ReportedGeometry,
  shapeNumber: number,
  answer: WarningsAnswer
): WarningResource[] {
  const { shape } = geometry;
  const boxes = shapeBoxes(shape);
  const shapeId = `${warning.key}-${shapeNumber}`;
  switch (shape.type) {
    case "Point": {
      const d = details(warning, geometry, answer, undefined);
      const value = note(warning, geometry, shape.coordinates, d);
      return [{ type: "notes", id: shapeId, shapeId, boxes, value }];
    }
    case "LineString":
      return notedPositions(shape.coordinates.length).flatMap((i) => {
        const at = shape.coordinates[i];
        if (at === undefined) {
          return [];
        }
        const d = details(warning, geometry, answer, i + 1);
        const value = note(warning, geometry, at, d);
        return [{ type: "notes" as const, id: `${shapeId}-${i + 1}`, shapeId, boxes, value }];
      });
    case "Polygon": {
      const d = details(warning, geometry, answer, undefined);
      const value = region(warning, shapeId, shape.coordinates, d);
      return [{ type: "regions", id: shapeId, shapeId, boxes, value }];
    }
  }
}

/** What a request asks for; only that is made. Everything when a field is absent. */
export interface ResourcesWanted {
  readonly type?: WarningResourceType;
  /** The id of one resource. */
  readonly id?: string;
  /** Whether a shape with these boxes around it is asked for. */
  readonly within?: (boxes: readonly BBox[]) => boolean;
}

function typeOf(shape: WarningShape): WarningResourceType {
  return shape.type === "Polygon" ? "regions" : "notes";
}

/**
 * The resources for the warnings in force (plan §7.1): a region for each
 * polygon, a note for each point and for each position of a line, up to
 * `MAX_LINE_NOTES` positions of one line. A warning
 * that is cancelled or expired has none, and neither has one without geometry:
 * there is no position to put it at (invariant 4). Each resource carries the
 * warning's text, authority, identifier, sources and the notice (invariants 5
 * and 6), and says so when a source that reported it is not current
 * (invariant 2).
 */
export function warningResources(
  answer: WarningsAnswer,
  { type, id, within }: ResourcesWanted = {}
): WarningResource[] {
  const made = answer.warnings
    .filter((w) => w.state.status === "inForce" && (id === undefined || id.startsWith(`${w.key}-`)))
    .flatMap((warning) =>
      warning.geometry.flatMap((geometry, i) =>
        (type === undefined || typeOf(geometry.shape) === type) &&
        (within === undefined || within(shapeBoxes(geometry.shape)))
          ? shapeResources(warning, geometry, i + 1, answer)
          : []
      )
    );
  return id === undefined ? made : made.filter((r) => r.id === id);
}
