import {
  isWellFormedShape,
  shapePositions,
  withinBBox,
  type Position,
  type WarningGeometry,
  type WarningShape
} from "../foundation/geometry";
import { warningKey } from "../foundation/key";
import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningKind,
  WarningObservation
} from "../foundation/model";
import { MINUTE_MS, normaliseIso, toIso } from "../foundation/time";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText } from "./bounded-fetch";

/**
 * Traficom's open WFS (plan §2.1): the Finnish warnings in force, as three
 * layers of point, line and area features. Field names as read on 2026-12-06;
 * `fixtures/traficom/` holds that read.
 */
export const TRAFICOM: SourceDescriptor = {
  id: "traficom",
  name: "Traficom",
  area: "Finland",
  serviceArea: [15, 57, 35, 72],
  attribution: "Finnish Transport and Communications Agency Traficom",
  licence: "CC BY 4.0",
  licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
  defaultIntervalMs: 15 * MINUTE_MS
};

const BASE = "https://julkinen.traficom.fi/inspirepalvelu/avoin/wfs";
export const TRAFICOM_LAYERS = [
  "navigational_warnings_p",
  "navigational_warnings_l",
  "navigational_warnings_a"
] as const;
const PAGE_SIZE = 1000;
const MAX_PAGES = 10;

export function traficomLayerUrl(layer: string, startIndex: number): string {
  return (
    `${BASE}?service=WFS&version=2.0.0&request=GetFeature&typeNames=avoin:${layer}` +
    `&outputFormat=application/json&srsName=EPSG:4326&count=${PAGE_SIZE}&startIndex=${startIndex}`
  );
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface LayerRead {
  readonly features: unknown[];
  readonly failure?: ReadFailure;
}

/**
 * All pages of one layer. Complete only when every page parses and the features
 * read are as many as the server's `numberMatched` (plan §6.1).
 */
async function readLayer(layer: string, ctx: ReadContext): Promise<LayerRead> {
  const features: unknown[] = [];
  const marker = (detail: string): LayerRead => ({
    features,
    failure: { kind: "completenessMarker", detail: `${layer}: ${detail}` }
  });
  let matched: number | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const fetched = await fetchText(traficomLayerUrl(layer, features.length), ctx, layer);
    if (!fetched.ok) {
      return { features, failure: fetched.failure };
    }
    let body: unknown;
    try {
      body = JSON.parse(fetched.body);
    } catch {
      return { features, failure: { kind: "parse", detail: `${layer} is not JSON` } };
    }
    if (!isObject(body) || !Array.isArray(body.features)) {
      return { features, failure: { kind: "parse", detail: `${layer} has no feature list` } };
    }
    const pageMatched = body.numberMatched;
    if (typeof pageMatched !== "number" || !Number.isInteger(pageMatched)) {
      return marker("no numberMatched");
    }
    if (matched !== undefined && pageMatched !== matched) {
      return marker("the list changed during the read");
    }
    matched = pageMatched;
    features.push(...(body.features as unknown[]));
    if (features.length >= matched || body.features.length === 0) {
      break;
    }
  }
  if (features.length !== matched) {
    return marker(`read ${features.length} of ${matched}`);
  }
  // A feature returned on two pages fills the count while another one is missing.
  const ids = features.map((f) => (isObject(f) ? f.id : undefined));
  return new Set(ids).size === ids.length ? { features } : marker("a feature was returned twice");
}

const MRN = /^urn:mrn:fin:navwarn:[A-Za-z0-9]+:([A-Za-z0-9]+):(\d{4}):(\d+)$/;

function kindOf(type: unknown): WarningKind {
  const name = typeof type === "string" ? type : "";
  if (/navarea/i.test(name)) {
    return "navarea";
  }
  if (/sub-?area/i.test(name)) {
    return "subarea";
  }
  if (/coastal/i.test(name)) {
    return "coastal";
  }
  return /local/i.test(name) ? "local" : "other";
}

function words(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function textOf(p: Json): Record<string, string> {
  const text: Record<string, string> = {};
  for (const lang of ["en", "fi", "sv"]) {
    const value = words(p[`WARNINGINFORMATION_${lang.toUpperCase()}`]);
    if (value !== undefined) {
      text[lang] = value;
    }
  }
  return text;
}

function position(value: unknown): Position {
  const pair = Array.isArray(value) ? (value as unknown[]) : [];
  return [pair[0] as number, pair[1] as number];
}

/** The feature's geometry as single shapes; `undefined` when it is not a GeoJSON geometry
 *  this adapter knows. Coordinates are checked afterwards, by `locate`. */
function shapesOf(geometry: Json): WarningShape[] | undefined {
  const c = geometry.coordinates;
  if (!Array.isArray(c)) {
    return undefined;
  }
  const list = c as unknown[];
  const line = (v: unknown): Position[] => (Array.isArray(v) ? v.map(position) : []);
  const polygon = (v: unknown): Position[][] => (Array.isArray(v) ? v.map(line) : []);
  switch (geometry.type) {
    case "Point":
      return [{ type: "Point", coordinates: position(c) }];
    case "MultiPoint":
      return list.map((v) => ({ type: "Point", coordinates: position(v) }));
    case "LineString":
      return [{ type: "LineString", coordinates: line(c) }];
    case "MultiLineString":
      return list.map((v) => ({ type: "LineString", coordinates: line(v) }));
    case "Polygon":
      return [{ type: "Polygon", coordinates: polygon(c) }];
    case "MultiPolygon":
      return list.map((v) => ({ type: "Polygon", coordinates: polygon(v) }));
    default:
      return undefined;
  }
}

type Located = Pick<WarningObservation, "geometry" | "unlocatedReason">;

/**
 * The feature's geometry, or the reason it is not used. Geometry outside the
 * service area is refused whole: with the two axes swapped by the server every
 * Finnish position lands outside it (invariant 4).
 */
function locate(geometry: unknown): Located {
  if (geometry === null || geometry === undefined) {
    return { geometry: [], unlocatedReason: "the source gave no geometry" };
  }
  const shapes = isObject(geometry) ? shapesOf(geometry) : undefined;
  if (shapes === undefined || shapes.length === 0 || !shapes.every(isWellFormedShape)) {
    return { geometry: [], unlocatedReason: "the source's geometry could not be read" };
  }
  const inside = shapes.every((s) =>
    shapePositions(s).every((p) => withinBBox(p, TRAFICOM.serviceArea))
  );
  if (!inside) {
    return {
      geometry: [],
      unlocatedReason: "the source's geometry lies outside its service area and was not used"
    };
  }
  return { geometry: shapes.map((shape): WarningGeometry => ({ provenance: "source", shape })) };
}

function linkOf(layer: string, featureId: unknown): string {
  const id = typeof featureId === "string" && /^[\w.-]+$/.test(featureId) ? featureId : undefined;
  return id === undefined
    ? traficomLayerUrl(layer, 0)
    : `${BASE}?service=WFS&version=2.0.0&request=GetFeature&typeNames=avoin:${layer}` +
        `&featureID=${id}&outputFormat=application/json&srsName=EPSG:4326`;
}

/** One feature as an observation, or the reason it cannot be one. */
export function mapFeature(feature: unknown, layer: string): WarningObservation | string {
  const p = isObject(feature) && isObject(feature.properties) ? feature.properties : undefined;
  if (!isObject(feature) || p === undefined) {
    return "a feature has no properties";
  }
  const identifier = words(p.MESSAGESERIESIDENTIFIERINTEROPERABILITYIDENTIFIER);
  const mrn = identifier === undefined ? null : MRN.exec(identifier);
  if (identifier === undefined || mrn === null) {
    return `feature ${String(feature.id)} has no warning identifier`;
  }
  const year = Number(mrn[2]);
  const number = Number(mrn[3]);
  if (p.MESSAGESERIESIDENTIFIERWARNINGNUMBER !== number || p.MESSAGESERIESIDENTIFIERYEAR !== year) {
    return `${identifier} disagrees with its number and year fields`;
  }
  const key = warningKey({ authority: TRAFICOM.name, series: mrn[1], number, year });
  const text = textOf(p);
  if (key === undefined || Object.keys(text).length === 0) {
    return `${identifier} has no ${key === undefined ? "usable number" : "text"}`;
  }
  const optional = {
    hazard: words(p.NAVWARNTYPEGENERAL_EN),
    hazardDetail: words(p.WARNINGINFORMATIONNAVWARNTYPEDETAILS_EN),
    issued: normaliseIso(p.PUBLICATIONTIME),
    area: words(p.GENERALAREALOCATIONNAME_EN) ?? words(p.GENERALAREALOCATIONNAME_FI),
    locality: words(p.LOCALITYLOCATIONNAME_EN) ?? words(p.LOCALITYLOCATIONNAME_FI)
  };
  return {
    key,
    authority: TRAFICOM.name,
    identifier,
    kind: kindOf(p.MESSAGESERIESIDENTIFIERWARNINGTYPE),
    text,
    cancels: [],
    ...locate(feature.geometry),
    link: linkOf(layer, feature.id),
    ...Object.fromEntries(Object.entries(optional).filter(([, v]) => v !== undefined))
  };
}

/** A warning with features in more than one layer is one observation with all their shapes. */
function merge(a: WarningObservation, b: WarningObservation): WarningObservation {
  const geometry = [...a.geometry, ...b.geometry];
  const { unlocatedReason, ...rest } = a;
  const reason = unlocatedReason ?? b.unlocatedReason;
  return {
    ...rest,
    geometry,
    ...(geometry.length === 0 && reason !== undefined ? { unlocatedReason: reason } : {})
  };
}

async function read(ctx: ReadContext): Promise<SourceRead> {
  const byKey = new Map<string, WarningObservation>();
  const unmapped: string[] = [];
  let failure: ReadFailure | undefined;
  for (const layer of TRAFICOM_LAYERS) {
    const layerRead = await readLayer(layer, ctx);
    failure ??= layerRead.failure;
    for (const feature of layerRead.features) {
      const mapped = mapFeature(feature, layer);
      if (typeof mapped === "string") {
        unmapped.push(mapped);
        continue;
      }
      const seen = byKey.get(mapped.key);
      byKey.set(mapped.key, seen === undefined ? mapped : merge(seen, mapped));
    }
  }
  const warnings = [...byKey.values()];
  if (failure === undefined && unmapped.length > 0) {
    failure = {
      kind: "unmappedItems",
      detail: `${unmapped.length} Traficom features not understood, first: ${unmapped[0]}`
    };
  }
  return failure === undefined
    ? { outcome: "complete", sourceId: TRAFICOM.id, at: toIso(ctx.now()), warnings }
    : incomplete(TRAFICOM.id, ctx.now(), failure, warnings);
}

export const traficom: SourceAdapter = { descriptor: TRAFICOM, read };
