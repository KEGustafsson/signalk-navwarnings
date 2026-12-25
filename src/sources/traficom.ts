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
import { geojsonShapes, isObject, sourceGeometry, type Json, type Located } from "./geojson";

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
  region: "baltic",
  defaultIntervalMs: 15 * MINUTE_MS
};

const BASE = "https://julkinen.traficom.fi/inspirepalvelu/avoin/wfs";
export const TRAFICOM_LAYERS = [
  "navigational_warnings_p",
  "navigational_warnings_l",
  "navigational_warnings_a"
] as const;
/** A layer with more features than this reads as incomplete. The read of 2026-12-06 had 6. */
const MAX_FEATURES = 2000;

export function traficomLayerUrl(layer: string): string {
  return (
    `${BASE}?service=WFS&version=2.0.0&request=GetFeature&typeNames=avoin:${layer}` +
    `&outputFormat=application/json&srsName=EPSG:4326&count=${MAX_FEATURES}`
  );
}

interface LayerRead {
  readonly features: unknown[];
  readonly failure?: ReadFailure;
}

/**
 * One layer in one request, so that the answer is one state of the list: read
 * over several pages, a list that changes between two of them can lose a
 * feature while the count and the feature ids still agree. Complete only when
 * the features are as many as the server's `numberMatched`, each once
 * (plan §6.1). The features that were read are returned either way.
 */
async function readLayer(layer: string, ctx: ReadContext): Promise<LayerRead> {
  const fetched = await fetchText(traficomLayerUrl(layer), ctx, layer);
  if (!fetched.ok) {
    return { features: [], failure: fetched.failure };
  }
  let body: unknown;
  try {
    body = JSON.parse(fetched.body);
  } catch {
    return { features: [], failure: { kind: "parse", detail: `${layer} is not JSON` } };
  }
  if (!isObject(body) || !Array.isArray(body.features)) {
    return { features: [], failure: { kind: "parse", detail: `${layer} has no feature list` } };
  }
  const features = body.features as unknown[];
  const marker = (detail: string): LayerRead => ({
    features,
    failure: { kind: "completenessMarker", detail: `${layer}: ${detail}` }
  });
  const matched = body.numberMatched;
  if (typeof matched !== "number" || !Number.isInteger(matched)) {
    return marker("no numberMatched");
  }
  if (features.length !== matched) {
    return marker(`read ${features.length} of ${matched}`);
  }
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

/**
 * The feature's geometry, or the reason it is not used. Geometry outside the
 * service area is refused whole (invariant 4).
 */
function locate(geometry: unknown): Located {
  if (geometry === null || geometry === undefined) {
    return { geometry: [], unlocatedReason: "the source gave no geometry" };
  }
  return sourceGeometry(geojsonShapes(geometry), TRAFICOM.serviceArea);
}

function linkOf(layer: string, featureId: unknown): string {
  const id = typeof featureId === "string" && /^[\w.-]+$/.test(featureId) ? featureId : undefined;
  return id === undefined
    ? traficomLayerUrl(layer)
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

/** The texts of `features` in `lang`, each that differs once, in order, a blank line between. */
function textsIn(features: readonly WarningObservation[], lang: string): string {
  const texts = features.map((f) => f.text[lang]).filter((t) => t !== undefined);
  return [...new Set(texts)].join("\n\n");
}

/**
 * The features of one warning, in one layer or more, as one observation with all their shapes and
 * all they say: two features with other texts are two parts of it (invariant 5). What else they
 * give is the first one's. The reason for geometry that was not used is kept even when another
 * feature located the warning.
 */
function merge(features: readonly [WarningObservation, ...WarningObservation[]]) {
  const [{ unlocatedReason: _first, ...rest }] = features;
  const langs = new Set(features.flatMap((f) => Object.keys(f.text)));
  const reason = features.find((f) => f.unlocatedReason !== undefined)?.unlocatedReason;
  return {
    ...rest,
    text: Object.fromEntries([...langs].map((lang) => [lang, textsIn(features, lang)])),
    geometry: features.flatMap((f) => f.geometry),
    ...(reason === undefined ? {} : { unlocatedReason: reason })
  };
}

async function read(ctx: ReadContext): Promise<SourceRead> {
  const byKey = new Map<string, [WarningObservation, ...WarningObservation[]]>();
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
      if (seen === undefined) {
        byKey.set(mapped.key, [mapped]);
      } else {
        seen.push(mapped);
      }
    }
  }
  const warnings = [...byKey.values()].map(merge);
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
