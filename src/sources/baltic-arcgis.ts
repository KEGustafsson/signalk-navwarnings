import type { WarningGeometry } from "../foundation/geometry";
import { warningKey, type WarningKey } from "../foundation/key";
import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningKind,
  WarningObservation
} from "../foundation/model";
import { HOUR_MS, MINUTE_MS, toIso } from "../foundation/time";
import type { NavWarnIdentifier } from "../text/identifier";
import { locateText, readTextEnd } from "../text/warning-text";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { objectId, queryAll, type ArcgisLayer, type Row } from "./arcgis";
import { geojsonShapes, sourceGeometry, type Json, type Located } from "./geojson";

/**
 * The Lithuanian and Estonian warning services (plan §2.1): one ArcGIS REST service each, with
 * a table of warnings and three layers of their points, lines and areas, joined on the table's
 * `globalid` and the layers' `warn_globalid`. Field names as read on 2026-12-12;
 * `fixtures/ltsa-lt/` and `fixtures/transpordiamet-ee/` hold that read. Neither service states
 * a licence.
 */
const NO_TERMS = "terms not stated by the service";

export const LTSA_LT: SourceDescriptor = {
  id: "ltsa-lt",
  name: "LTSA (Lithuania)",
  area: "Lithuanian waters, South-Eastern Baltic",
  serviceArea: [18, 54.5, 22.5, 57],
  attribution: "Lithuanian Transport Safety Administration (LTSA)",
  licence: NO_TERMS,
  licenceUrl:
    "https://hydro.eltsa.lt/arcgis/rest/services/Hosted/MaritimeWarnings_LT/FeatureServer",
  region: "baltic",
  defaultIntervalMs: 30 * MINUTE_MS
};

export const TRANSPORDIAMET_EE: SourceDescriptor = {
  id: "transpordiamet-ee",
  name: "Transpordiamet (Estonia)",
  area: "Estonian coastal and inland waters",
  serviceArea: [20, 57.3, 28.5, 60.5],
  attribution: "Estonian Transport Administration (Transpordiamet)",
  licence: NO_TERMS,
  licenceUrl:
    "https://gis.transpordiamet.ee/arcgis/rest/services/navigatsioonihoiatused/nav_hoiatused_avalik/MapServer",
  region: "baltic",
  defaultIntervalMs: 30 * MINUTE_MS
};

/** What differs between the two services. */
interface Service {
  readonly descriptor: SourceDescriptor;
  readonly base: string;
  readonly table: number;
  /** Points, lines, areas. */
  readonly layers: readonly number[];
  /** As the warnings name each other on NAVTEX: `LITHUANIAN NAV WARN 092/26`. */
  readonly authority: string;
  /** The text by language, verbatim but for `<br>` written as a line break. */
  readonly text: (row: Json) => Record<string, string>;
  /** Text languages to read a position from, first found first, when the source gives none. */
  readonly locateFrom: readonly string[];
  /** The series letter, `undefined` for none, or the reason the row cannot be keyed. */
  readonly series: (row: Json) => { readonly series?: string } | string;
  readonly area: (row: Json) => string | undefined;
  readonly kind: (row: Json) => WarningKind;
}

/**
 * `status` 2 is a warning in force. The coded-value domain of the field, in the table's own
 * description (`/<table>?f=json`, recorded as `<table>.metadata.json`), names 0 a draft, 1
 * waiting for publication, 2 in force and 3 archived: `Juodraštis`, `Laukia paskelbimo`,
 * `Galioja`, `Archyvas` in Lithuania, `Mustand`, `Avaldamise ootel`, `Kehtivad`,
 * `Arhiveeritud` in Estonia. Transpordiamet's own map (`gis.transpordiamet.ee/navhoiatused`)
 * asks for `status = 2`.
 */
const IN_FORCE = 2;
/** `geometry_exists` 1 (`Ne`, `Ei`) says the warning has no position; 0 says it has one. */
const NO_POSITION = 1;

/** Warnings per geometry request, so that the `IN` list keeps the address short. */
const IDS_PER_QUERY = 50;

const GUID = /^\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\}$/;

function words(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/**
 * The field's text with each `<br>`, and the line break written after it, as one line break;
 * every other character as the source sent it, its line endings and white space too (invariant 5).
 */
function lines(value: unknown): string | undefined {
  return words(value)?.replace(/<br\s*\/?>[ \t]*(?:\r\n|\r|\n)?/gi, "\n");
}

/** The title, then the text, each as the source writes it. */
function titled(title: unknown, text: unknown): string | undefined {
  const parts = [words(title), lines(text)].filter((p): p is string => p !== undefined);
  return parts.length === 0 ? undefined : parts.join("\n");
}

function texts(
  entries: readonly (readonly [string, string | undefined])[]
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [lang, value] of entries) {
    if (value !== undefined) {
      out[lang] = value;
    }
  }
  return out;
}

const LT_BASE =
  "https://hydro.eltsa.lt/arcgis/rest/services/Hosted/MaritimeWarnings_LT/FeatureServer";
const EE_BASE =
  "https://gis.transpordiamet.ee/arcgis/rest/services/navigatsioonihoiatused/nav_hoiatused_avalik/MapServer";

/**
 * Lithuania writes a warning's series in `comments`: `(T)` on 182 of the 288 rows of
 * 2026-12-12, `(P)` on 10, `T)` on one archived row, nothing on the rest. The warnings cite
 * them as `LITHUANIAN NAV WARN 074(T)/26`, so `(T)` keys as `identifier.ts` keys that.
 * Anything else in `comments` is not a series the adapter knows, and the row is not keyed.
 */
function lithuanianSeries(row: Json): { readonly series?: string } | string {
  const comment = words(row.comments);
  if (comment === undefined) {
    return {};
  }
  const m = /^\s*\(?([A-Z])\)\s*$/.exec(comment);
  return m === null ? `its comments "${comment.slice(0, 40)}" are not a series` : { series: m[1] };
}

const LITHUANIA: Service = {
  descriptor: LTSA_LT,
  base: LT_BASE,
  table: 3,
  layers: [0, 1, 2],
  authority: "LITHUANIAN NAV WARN",
  text: (row) =>
    texts([
      ["en", titled(row.ntfct_title_eng, row.ntfct_text_eng)],
      ["lt", titled(row.ntfct_title_lt, row.ntfct_text_lt)]
    ]),
  locateFrom: ["en"],
  series: lithuanianSeries,
  area: (row) => words(row.area_eng)?.trim(),
  // The Sjöfartsverket page files `LITHUANIAN NAV WARN 092/26` as coastal; the table does
  // not say which warnings are broadcast.
  kind: () => "coastal"
};

/** The coded values of Estonia's `area_eng`, from the table's description of 2026-12-12. */
const ESTONIAN_AREAS: Readonly<Record<string, string>> = {
  soo: "Gulf of Finland",
  vai: "Väinameri",
  lii: "Gulf of Riga",
  laa: "Northern Baltic Sea",
  sis: "Inland waters",
  ran: "Estonian coastal waters"
};

/** `warning_output` 2: website, Tallinn radio and NAVTEX. 0 and 1 are not on NAVTEX. */
const ON_NAVTEX = 2;

const ESTONIA: Service = {
  descriptor: TRANSPORDIAMET_EE,
  base: EE_BASE,
  table: 4,
  layers: [0, 1, 2],
  authority: "ESTONIAN NAV WARN",
  // `ntfct_text_radio` is the English text in the form read on Tallinn radio and NAVTEX, kept
  // under a private-use language tag of its own.
  text: (row) =>
    texts([
      ["en", titled(row.ntfct_title_eng, row.ntfct_text_eng)],
      ["et", titled(row.ntfct_title_est, row.ntfct_text_est)],
      ["en-x-radio", lines(row.ntfct_text_radio)]
    ]),
  // The radio text writes positions as NAVTEX does (`59-35.085N 024-32.698E`), the form the
  // parser's grammar was grown from (plan §5); the web text (`59°42.09′N, 026°30.33′E`) when
  // there is none.
  locateFrom: ["en-x-radio", "en"],
  series: () => ({}),
  area: (row) => {
    const code = words(row.area_eng)?.trim();
    return code === undefined ? undefined : (ESTONIAN_AREAS[code] ?? code);
  },
  kind: (row) => (row.warning_output === ON_NAVTEX ? "coastal" : "local")
};

/** The Baltic states' winter time, UTC+2: the year a warning is numbered in. */
const EET_MS = 2 * HOUR_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * The furthest a time can be from 1970 and still be a date, with a day to spare for reading a
 * midnight `date_to` as the end of its day: a safe integer past it throws when written as ISO.
 */
const LAST_EPOCH_MS = 8.64e15 - DAY_MS;

function epochMs(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    Math.abs(value) <= LAST_EPOCH_MS
    ? value
    : undefined;
}

/**
 * The identifier the warnings use for each other, from the row's number, series and
 * `date_from`. The table states no year. Numbers start again at 1 each January, and each
 * row's number falls in the year of its `date_from` (288 Lithuanian rows of 2021 to 2026,
 * 11 Estonian rows; `092/26`, `188/26` and `203/26` on the Sjöfartsverket page of
 * 2026-12-12), so that is the year, read in the Baltic states' winter time.
 */
function identifierOf(
  service: Service,
  row: Json
): { readonly id: NavWarnIdentifier; readonly written: string } | string {
  const number = row.warning_number;
  const from = epochMs(row.date_from);
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1) {
    return "it has no warning number";
  }
  if (from === undefined) {
    return `${number} has no date_from to take its year from`;
  }
  const series = service.series(row);
  if (typeof series === "string") {
    return `${number}: ${series}`;
  }
  const year = new Date(from + EET_MS).getUTCFullYear();
  const key = warningKey({ authority: service.authority, ...series, number, year });
  if (key === undefined) {
    return `${number} has no usable number or year`;
  }
  const letter = series.series === undefined ? "" : `(${series.series})`;
  const yy = String(year % 100).padStart(2, "0");
  return {
    id: { authority: service.authority, ...series, number, year, key },
    written: `${service.authority} ${String(number).padStart(3, "0")}${letter}/${yy}`
  };
}

/**
 * The end: the latest of `date_to` and the cancel times in the English texts (plan §5).
 * `date_to` is stored in UTC (Lithuania's `dateFieldsTimeReference`; Estonia's `date_to` of
 * 2026-12-17 15:00 is the 17:00 local time its text states). One of exactly midnight is read
 * as the end of that day: Lithuania's 64(T)/26 has `date_to` 2026-10-04 00:00 and text
 * `CANCEL THIS MSG 050000 UTC OCT 26`. Of two, the later counts, so a mistyped date never
 * ends a warning early.
 */
function endOf(
  row: Json,
  text: Readonly<Record<string, string>>,
  id: NavWarnIdentifier,
  anchorMs: number
): { readonly cancels: WarningKey[]; readonly validUntil?: string } {
  const issued = epochMs(row.date_from);
  const cancels = new Set<WarningKey>();
  const ends: number[] = [];
  const to = epochMs(row.date_to);
  if (to !== undefined) {
    ends.push(to % DAY_MS === 0 ? to + DAY_MS : to);
  }
  for (const lang of ["en", "en-x-radio"]) {
    const written = text[lang];
    if (written === undefined) {
      continue;
    }
    const end = readTextEnd(written, id, issued, anchorMs);
    end.cancels.forEach((k) => cancels.add(k));
    if (end.validUntil !== undefined) {
      ends.push(Date.parse(end.validUntil));
    }
  }
  const last = ends.reduce((a, b) => Math.max(a, b), -Infinity);
  return {
    cancels: [...cancels],
    ...(Number.isFinite(last) ? { validUntil: toIso(last) } : {})
  };
}

/** One geometry feature's shapes, or the reason they are not used. */
function featureShapes(row: Row, service: Service): Located {
  if (row.geometry === null || row.geometry === undefined) {
    return { geometry: [], unlocatedReason: "a shape of the source's geometry is empty" };
  }
  return sourceGeometry(geojsonShapes(row.geometry), service.descriptor.serviceArea);
}

/**
 * The warning's shapes: the source's, or else those read from its text, labelled as parsed
 * with their spans (invariant 4). With none of either the warning is unlocated with the reason.
 */
function locate(
  service: Service,
  row: Json,
  features: readonly Row[],
  text: Readonly<Record<string, string>>,
  geometryFailure: string | undefined
): Located {
  const geometry: WarningGeometry[] = [];
  const reasons: string[] = geometryFailure === undefined ? [] : [geometryFailure];
  for (const feature of features) {
    const located = featureShapes(feature, service);
    located.geometry.forEach((g) => geometry.push(g));
    if (located.unlocatedReason !== undefined) {
      reasons.push(located.unlocatedReason);
    }
  }
  if (geometry.length > 0) {
    return reasons.length === 0 ? { geometry } : { geometry, unlocatedReason: reasons.join("; ") };
  }
  const stated = row.geometry_exists === NO_POSITION;
  if (!stated && reasons.length === 0) {
    reasons.push("the source gave no geometry for it");
  }
  const lang = service.locateFrom.find((l) => text[l] !== undefined);
  const fromText =
    lang === undefined
      ? { geometry: [], unlocatedReason: "it has no English text to read a position from" }
      : locateText(text[lang] as string, lang, service.descriptor.serviceArea);
  if (fromText.unlocatedReason !== undefined) {
    reasons.push(fromText.unlocatedReason);
  }
  const prefix = stated ? ["the source states no position for it"] : [];
  const all = fromText.geometry.length > 0 ? reasons : [...prefix, ...reasons];
  return all.length === 0
    ? { geometry: fromText.geometry }
    : { geometry: fromText.geometry, unlocatedReason: all.join("; ") };
}

/** A warning before its geometry is read. */
export type Unplaced = Omit<WarningObservation, "geometry" | "unlocatedReason">;

interface Mapped {
  readonly observation: Unplaced;
  readonly row: Json;
  readonly globalid: string;
}

/** A row as a warning, without its geometry, or the reason it cannot be one. */
function mapRow(service: Service, row: Row, anchorMs: number): Mapped | string {
  const a = row.attributes;
  const oid = objectId(row);
  const what = `${service.descriptor.id} row ${oid ?? "without objectid"}`;
  if (a.status !== IN_FORCE) {
    return `${what} has status ${String(a.status)}, not ${IN_FORCE}`;
  }
  const globalid = typeof a.globalid === "string" && GUID.test(a.globalid) ? a.globalid : undefined;
  if (oid === undefined || globalid === undefined) {
    return `${what} has no globalid`;
  }
  const ident = identifierOf(service, a);
  if (typeof ident === "string") {
    return `${what}: ${ident}`;
  }
  const text = service.text(a);
  if (Object.keys(text).length === 0) {
    return `${what}: ${ident.written} has no text`;
  }
  // A `date_to` that is no time is no row to publish: read as none, it would leave the warning
  // open on a value the source meant as an end.
  if (a.date_to !== null && a.date_to !== undefined && epochMs(a.date_to) === undefined) {
    return `${what}: ${ident.written} has a date_to that is no time`;
  }
  const area = service.area(a);
  const issued = epochMs(a.date_from) as number;
  return {
    globalid,
    row: a,
    observation: {
      key: ident.id.key,
      authority: service.authority,
      identifier: ident.written,
      kind: service.kind(a),
      text,
      issued: toIso(issued),
      ...endOf(a, text, ident.id, anchorMs),
      ...(area === undefined ? {} : { area }),
      link: `${service.base}/${service.table}/query?where=objectid%3D${oid}&outFields=*&f=json`
    }
  };
}

export function arcgisLayer(service: Service, layer: number): ArcgisLayer {
  return {
    base: service.base,
    layer,
    label: `${service.descriptor.id} layer ${layer}`,
    format: layer === service.table ? "json" : "geojson"
  };
}

interface Geometry {
  /** Features by `warn_globalid` in upper case. */
  readonly byWarning: Map<string, Row[]>;
  readonly failure?: ReadFailure;
}

/** The geometry of the warnings `globalids`, from each layer in turn. */
async function readGeometry(
  service: Service,
  globalids: readonly string[],
  ctx: ReadContext
): Promise<Geometry> {
  const byWarning = new Map<string, Row[]>();
  let failure: ReadFailure | undefined;
  for (const layer of service.layers) {
    for (let i = 0; i < globalids.length; i += IDS_PER_QUERY) {
      const ids = globalids.slice(i, i + IDS_PER_QUERY).map((g) => `'${g}'`);
      const where = `warn_globalid IN (${ids.join(",")})`;
      const read = await queryAll(arcgisLayer(service, layer), where, ctx);
      failure ??= read.failure;
      for (const row of read.rows) {
        const owner = row.attributes.warn_globalid;
        const id = typeof owner === "string" ? owner.toUpperCase() : "";
        byWarning.set(id, (byWarning.get(id) ?? []).concat([row]));
      }
    }
  }
  return failure === undefined ? { byWarning } : { byWarning, failure };
}

function byGeomOrder(a: Row, b: Row): number {
  const order = (r: Row): number =>
    typeof r.attributes.geom_order === "number" ? r.attributes.geom_order : 0;
  return order(a) - order(b) || (objectId(a) ?? 0) - (objectId(b) ?? 0);
}

async function readService(service: Service, ctx: ReadContext): Promise<SourceRead> {
  const id = service.descriptor.id;
  const anchorMs = ctx.now();
  const table = await queryAll(arcgisLayer(service, service.table), `status=${IN_FORCE}`, ctx);
  let failure = table.failure;
  const mapped: Mapped[] = [];
  const unmapped: string[] = [];
  const keys = new Set<string>();
  for (const row of table.rows) {
    const m = mapRow(service, row, anchorMs);
    if (typeof m === "string") {
      unmapped.push(m);
    } else if (keys.has(m.observation.key)) {
      unmapped.push(`${m.observation.identifier} is listed twice`);
    } else {
      keys.add(m.observation.key);
      mapped.push(m);
    }
  }
  const geometry =
    mapped.length === 0
      ? { byWarning: new Map<string, Row[]>() }
      : await readGeometry(
          service,
          mapped.map((m) => m.globalid),
          ctx
        );
  failure ??= geometry.failure;
  const geometryFailure =
    geometry.failure === undefined
      ? undefined
      : `the source's geometry was not read: ${geometry.failure.detail}`;
  const warnings = mapped.map(({ observation, row, globalid }): WarningObservation => {
    const features = (geometry.byWarning.get(globalid.toUpperCase()) ?? []).sort(byGeomOrder);
    return { ...observation, ...locate(service, row, features, observation.text, geometryFailure) };
  });
  if (failure === undefined && unmapped.length > 0) {
    failure = {
      kind: "unmappedItems",
      detail: `${unmapped.length} rows not understood, first: ${unmapped[0]}`
    };
  }
  return failure === undefined
    ? { outcome: "complete", sourceId: id, at: toIso(anchorMs), warnings }
    : incomplete(id, anchorMs, failure, warnings);
}

const SERVICES: Readonly<Record<string, Service>> = {
  [LTSA_LT.id]: LITHUANIA,
  [TRANSPORDIAMET_EE.id]: ESTONIA
};

/** One table row of `sourceId` as a warning without its geometry, or why it cannot be one. */
export function mapTableRow(
  sourceId: string,
  attributes: Json,
  anchorMs: number
): Unplaced | string {
  const service = SERVICES[sourceId];
  if (service === undefined) {
    return `no service ${sourceId}`;
  }
  const m = mapRow(service, { attributes }, anchorMs);
  return typeof m === "string" ? m : m.observation;
}

export const ltsaLt: SourceAdapter = {
  descriptor: LTSA_LT,
  read: (ctx) => readService(LITHUANIA, ctx)
};

export const transpordiametEe: SourceAdapter = {
  descriptor: TRANSPORDIAMET_EE,
  read: (ctx) => readService(ESTONIA, ctx)
};
