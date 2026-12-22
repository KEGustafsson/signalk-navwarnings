import type { ReadFailure } from "../foundation/model";
import type { ReadContext } from "./adapter";
import { fetchText } from "./bounded-fetch";
import { isObject, type Json } from "./geojson";

/** One layer or table of an ArcGIS REST service (`.../FeatureServer/3`, `.../MapServer/0`). */
export interface ArcgisLayer {
  /** The service's address, without the layer. */
  readonly base: string;
  readonly layer: number;
  /** For failures: `ltsa-lt layer 3`. */
  readonly label: string;
  /** `json` for a table; `geojson` for a layer, asked in WGS 84 (`outSR=4326`). */
  readonly format: "json" | "geojson";
}

/** Rows per request, under the `maxRecordCount` of 2000 that both services of 2026-12-12 state. */
export const PAGE = 1000;
/** A list longer than this reads as incomplete. */
export const MAX_ROWS = 5000;

function queryUrl(layer: ArcgisLayer, where: string, extra: string): string {
  return `${layer.base}/${layer.layer}/query?where=${encodeURIComponent(where)}${extra}`;
}

export function countUrl(layer: ArcgisLayer, where: string): string {
  return queryUrl(layer, where, "&returnCountOnly=true&f=json");
}

export function rowsUrl(layer: ArcgisLayer, where: string): string {
  const format = layer.format === "json" ? "&f=json" : "&outSR=4326&f=geojson";
  return queryUrl(
    layer,
    where,
    `&outFields=*&orderByFields=objectid&resultRecordCount=${PAGE}${format}`
  );
}

/** A row's attributes (JSON) or properties (GeoJSON), and its geometry if it has one. */
export interface Row {
  readonly attributes: Json;
  readonly geometry?: unknown;
}

export interface Rows {
  readonly rows: Row[];
  readonly failure?: ReadFailure;
}

type Answer = { readonly body: Json } | { readonly failure: ReadFailure };

/** An ArcGIS answer as an object. The server answers an error as HTTP 200 with `error`. */
async function answer(url: string, ctx: ReadContext, label: string): Promise<Answer> {
  const fetched = await fetchText(url, ctx, label);
  if (!fetched.ok) {
    return { failure: fetched.failure };
  }
  let body: unknown;
  try {
    body = JSON.parse(fetched.body);
  } catch {
    return { failure: { kind: "parse", detail: `${label} is not JSON` } };
  }
  if (!isObject(body)) {
    return { failure: { kind: "parse", detail: `${label} is not a JSON object` } };
  }
  if (body.error !== undefined) {
    const error = isObject(body.error) ? body.error : {};
    const message = typeof error.message === "string" ? error.message : "no message";
    return { failure: { kind: "parse", detail: `${label} answered an error: ${message}` } };
  }
  return { body };
}

/** The rows of a JSON or GeoJSON answer, or `undefined` when it has no feature list. */
function rowsOf(body: Json): Row[] | undefined {
  if (!Array.isArray(body.features)) {
    return undefined;
  }
  return (body.features as unknown[]).map((f): Row => {
    const feature = isObject(f) ? f : {};
    const attributes = feature.attributes ?? feature.properties;
    return { attributes: isObject(attributes) ? attributes : {}, geometry: feature.geometry };
  });
}

/**
 * Whether the server held rows back: `exceededTransferLimit`, which a JSON answer has at its top
 * and a GeoJSON one under `properties`. Either is taken in either.
 */
export function exceeded(body: Json): boolean {
  return (
    body.exceededTransferLimit === true ||
    (isObject(body.properties) && body.properties.exceededTransferLimit === true)
  );
}

export function objectId(row: Row): number | undefined {
  const id = row.attributes.objectid;
  return typeof id === "number" && Number.isSafeInteger(id) ? id : undefined;
}

function marker(rows: Row[], label: string, detail: string): Rows {
  return { rows, failure: { kind: "completenessMarker", detail: `${label}: ${detail}` } };
}

/**
 * Every row that `where` selects, and the reason when they are not provably all (plan §6.1).
 * The server's count (`returnCountOnly=true`) is asked first, then the rows by `objectid`, in
 * pages of `PAGE`, each page after the last `objectid` read. Paging by `objectid`, not by
 * `resultOffset`, means that a row deleted between two pages cannot move a row that stays in
 * the list back past the page boundary unread. Complete only when the rows read equal the
 * count, each `objectid` once, and the last page does not say that the server held rows back
 * (`exceededTransferLimit`). A row added or deleted between the count and the rows makes the
 * two disagree, and the read is incomplete; the next one agrees. The rows that were read are
 * returned either way.
 */
export async function queryAll(layer: ArcgisLayer, where: string, ctx: ReadContext): Promise<Rows> {
  const counted = await answer(countUrl(layer, where), ctx, `${layer.label} count`);
  if ("failure" in counted) {
    return { rows: [], failure: counted.failure };
  }
  const count = counted.body.count;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
    return marker([], layer.label, "no count");
  }
  if (count > MAX_ROWS) {
    return marker([], layer.label, `${count} rows, over ${MAX_ROWS}`);
  }
  return readPages(layer, where, count, ctx);
}

async function readPages(
  layer: ArcgisLayer,
  where: string,
  count: number,
  ctx: ReadContext
): Promise<Rows> {
  const rows: Row[] = [];
  let held = false;
  let after: number | undefined;
  for (let page = 0; page <= Math.ceil(count / PAGE); page++) {
    const pageWhere = after === undefined ? where : `(${where}) AND objectid>${after}`;
    const got = await answer(rowsUrl(layer, pageWhere), ctx, layer.label);
    if ("failure" in got) {
      return { rows, failure: got.failure };
    }
    const pageRows = rowsOf(got.body);
    if (pageRows === undefined) {
      return { rows, failure: { kind: "parse", detail: `${layer.label} has no feature list` } };
    }
    for (const row of pageRows) {
      rows.push(row);
    }
    // A page that says `exceededTransferLimit` has more rows after it, and the next page reads
    // them from its last objectid on; only the last page's word says rows were held back.
    held = exceeded(got.body);
    const last = pageRows[pageRows.length - 1];
    after = last === undefined ? undefined : objectId(last);
    if (after === undefined || rows.length >= count) {
      break;
    }
  }
  const ids = new Set(rows.map(objectId));
  if (ids.has(undefined) || ids.size !== rows.length) {
    return marker(rows, layer.label, "a row without an objectid of its own");
  }
  if (rows.length !== count) {
    return marker(rows, layer.label, `read ${rows.length} of ${count}`);
  }
  return held ? marker(rows, layer.label, "the server held rows back") : { rows };
}
