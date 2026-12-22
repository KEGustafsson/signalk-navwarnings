import { warningKey } from "../foundation/key";
import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningObservation
} from "../foundation/model";
import { HOUR_MS, MINUTE_MS, toIso } from "../foundation/time";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText } from "./bounded-fetch";
import { geojsonShapes, isObject, sourceGeometry, type Json, type Located } from "./geojson";
import { decodeHtml } from "./html";

/**
 * The U.S. Coast Guard Navigation Center's MSI layers (plan §2.1): the notices of the Local
 * Notice to Mariners in force, as GeoJSON files that `https://navcen.uscg.gov/msi` loads.
 * Read on 2026-12-12; `fixtures/uscg-navcen/` holds that read.
 *
 * The page finds the files through `fileIndexNew.json`: per layer, `<layer>_` with the
 * number of files, `counter`, and the time they were last written. A layer's files are
 * `<layer>_1.geojson` to `<layer>_<counter>.geojson`. Older files past the counter stay on
 * the server (`hazNav_2` of 2026-10-15 beside a counter of 1) and are not read.
 */
export const USCG_NAVCEN: SourceDescriptor = {
  id: "uscg-navcen",
  name: "USCG NAVCEN MSI",
  area:
    "U.S. waters by Coast Guard district: Local Notice to Mariners notices (hazards, construction, " +
    "marine events, safety zones, bridges, naval and space operations, MSIBs and others); " +
    "aids-to-navigation discrepancies and changes are not read",
  // U.S. waters lie on both sides of the antimeridian: the notices of 2026-12-12 reach 166.6E
  // (District 17) and 17.9S (District 14).
  serviceArea: [-180, -20, 180, 75],
  attribution: "U.S. Coast Guard Navigation Center (NAVCEN)",
  licence: "terms not stated by the service",
  licenceUrl: "https://navcen.uscg.gov/msi",
  region: "north-america",
  defaultIntervalMs: 60 * MINUTE_MS
};

const BASE = "https://navcen.uscg.gov/sites/default/files/msi";
export const NAVCEN_INDEX_URL = `${BASE}/fileIndexNew.json`;
export const navcenFileUrl = (layer: string, n: number): string => `${BASE}/${layer}_${n}.geojson`;

/** The layers of notices with `MSI_UID`, `BEGIN_DATE` and `END_DATE`, as the index names them. */
export const NAVCEN_LAYERS: readonly string[] = [
  ...["bridge", "hazNav", "marCon", "marEvent", "misc", "msib", "navalAct", "safeZone"].flatMap(
    (l) => [l, `${l}Line`, `${l}Poly`]
  ),
  ...["spaceOps", "tessAdv"].flatMap((l) => [l, `${l}Line`, `${l}Poly`]),
  "autoVesselPoint",
  "autoVesselLine",
  "autoVesselPoly"
];

/**
 * Layers the index lists that are not read: aid discrepancies and temporary changes (keyed by
 * `LNM_UID`, with no dates), aid changes and proposed and advance notices of them, and buoy
 * reports.
 */
const NOT_READ: ReadonlySet<string> = new Set([
  "buoys",
  "discFedAid",
  "discFedAidCor",
  "discPriAid",
  "discPriAidCor",
  "tmpChange",
  "tmpChangeCor",
  "change",
  "changeAdvNot",
  "changeAdvNotLine",
  "changeAdvNotPoly",
  "changeProp",
  "changePropLine",
  "changePropPoly"
]);

/**
 * A layer of more files than this reads as incomplete, and only its first `MAX_FILES` files
 * are read. The read of 2026-12-12 had at most one.
 */
const MAX_FILES = 20;
const PARALLEL = 4;
const DAY_MS = 24 * HOUR_MS;
/** The farthest offsets from UTC on Earth: a date starts at UTC+14 and ends at UTC-12. */
const EARLIEST_START_MS = 14 * HOUR_MS;
const LATEST_END_MS = DAY_MS + 12 * HOUR_MS;

type Step<T> = { ok: true; value: T } | { ok: false; failure: ReadFailure };

const fail = <T>(kind: ReadFailure["kind"], detail: string): Step<T> => ({
  ok: false,
  failure: { kind, detail }
});

interface Index {
  /** The body as sent, compared with the index read after the files. */
  readonly body: string;
  /** Files per layer read. */
  readonly files: ReadonlyMap<string, number>;
  /** Why the index does not name the whole list; the layers it names are still read. */
  readonly problem?: ReadFailure;
}

/**
 * The index, or why it does not read. A layer this module does not know, a layer with no file
 * count, a layer missing or one of too many files makes the read incomplete: its notices would
 * be missing without a word (invariant 2). The other layers are still read.
 */
export async function readIndex(ctx: ReadContext): Promise<Step<Index>> {
  const fetched = await fetchText(NAVCEN_INDEX_URL, ctx, "the NAVCEN file index");
  if (!fetched.ok) {
    return { ok: false, failure: fetched.failure };
  }
  let body: unknown;
  try {
    body = JSON.parse(fetched.body);
  } catch {
    return fail("parse", "the NAVCEN file index is not JSON");
  }
  if (!isObject(body)) {
    return fail("parse", "the NAVCEN file index is not a JSON object");
  }
  const { files, problem } = indexFiles(body);
  return { ok: true, value: { body: fetched.body, files, ...(problem ? { problem } : {}) } };
}

/** The files of each layer read, and the first reason the index does not name them all. */
function indexFiles(body: Json): { files: Map<string, number>; problem?: ReadFailure } {
  const files = new Map<string, number>();
  const problems: ReadFailure[] = [];
  const note = (kind: ReadFailure["kind"], detail: string): number =>
    problems.push({ kind, detail });
  const seen = new Set<string>();
  for (const [name, entry] of Object.entries(body)) {
    const layer = name.endsWith("_") ? name.slice(0, -1) : name;
    if (seen.has(layer)) {
      // A second count for a layer would hide the first, and the files it counts.
      note("completenessMarker", `the NAVCEN file index lists ${name}, a layer it lists already`);
      continue;
    }
    seen.add(layer);
    const counter = isObject(entry) ? entry.counter : undefined;
    const counted = typeof counter === "number" && Number.isSafeInteger(counter) && counter >= 0;
    if (NOT_READ.has(layer)) {
      continue;
    } else if (!NAVCEN_LAYERS.includes(layer)) {
      note("completenessMarker", `the NAVCEN file index lists ${name}, a layer not known`);
    } else if (!counted) {
      note("parse", `the NAVCEN file index gives ${name} no file count`);
    } else {
      files.set(layer, counter);
    }
  }
  const missing = NAVCEN_LAYERS.find((l) => !seen.has(l));
  if (missing !== undefined) {
    note("completenessMarker", `the NAVCEN file index does not list ${missing}_`);
  }
  const over = [...files].find(([, n]) => n > MAX_FILES);
  if (over !== undefined) {
    note("completenessMarker", `${over[0]} has ${over[1]} files, more than ${MAX_FILES}`);
  }
  const [first] = problems;
  return first === undefined ? { files } : { files, problem: first };
}

interface FileRead {
  readonly url: string;
  readonly features: readonly unknown[];
  readonly failure?: ReadFailure;
}

/**
 * One file of a layer. The files are ArcGIS query answers: one that stops at the server's
 * limit says `"properties": {"exceededTransferLimit": true}` (`discFedAid_1` and `_2` of
 * 2026-12-12, 1 000 features each, beside `_3` of 173 without it). So every file of a
 * layer but the last says so, and the last does not: else the layer has more notices than
 * its files hold, or the index and the files are of two runs. A layer with no notice has no
 * file, or its last one is not written again, so a file of the index that holds none is not
 * taken as every notice of its layer withdrawn.
 */
async function readFile(
  layer: string,
  n: number,
  count: number,
  ctx: ReadContext
): Promise<FileRead> {
  const url = navcenFileUrl(layer, n);
  const label = `${layer}_${n}.geojson`;
  const fetched = await fetchText(url, ctx, label);
  if (!fetched.ok) {
    return { url, features: [], failure: fetched.failure };
  }
  let body: unknown;
  try {
    body = JSON.parse(fetched.body);
  } catch {
    return { url, features: [], failure: { kind: "parse", detail: `${label} is not JSON` } };
  }
  if (!isObject(body) || body.type !== "FeatureCollection" || !Array.isArray(body.features)) {
    return {
      url,
      features: [],
      failure: { kind: "parse", detail: `${label} is not a FeatureCollection` }
    };
  }
  const features = body.features as unknown[];
  if (features.length === 0) {
    return {
      url,
      features,
      failure: {
        kind: "completenessMarker",
        detail: `${label} holds no notice, though the index counts it`
      }
    };
  }
  const more = isObject(body.properties) && body.properties.exceededTransferLimit === true;
  if (more === (n === count)) {
    const detail = more
      ? `${label} is cut at the server's limit and is the last of ${count} files`
      : `${label} is whole but the index names ${count} files`;
    return { url, features, failure: { kind: "completenessMarker", detail } };
  }
  return { url, features };
}

/**
 * Each file of each layer. `PARALLEL` at a time, so the server is not sent some 30 requests at
 * once; in index order, so the failure named first and the notice kept of a key listed twice
 * are the same on every read.
 */
async function readFiles(
  files: ReadonlyMap<string, number>,
  ctx: ReadContext
): Promise<FileRead[]> {
  const jobs: { layer: string; n: number; count: number }[] = [];
  for (const [layer, count] of files) {
    for (let n = 1; n <= Math.min(count, MAX_FILES); n += 1) {
      jobs.push({ layer, n, count });
    }
  }
  const out: FileRead[] = new Array<FileRead>(jobs.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < jobs.length) {
      const i = next;
      next += 1;
      const job = jobs[i] as (typeof jobs)[number];
      out[i] = await readFile(job.layer, job.n, job.count, ctx);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return out;
}

const NOTICE_DATE = {
  From: /\bFrom: (\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/,
  To: /\bTo: (\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/
} as const;

/**
 * The date a notice's text gives after `From:` or `To:` (`From: 2027-1-05 To: 2027-01-25`),
 * as milliseconds at 00:00 UTC of that date; `undefined` when there is none or it is not in
 * the calendar.
 */
export function noticeDate(text: string, which: keyof typeof NOTICE_DATE): number | undefined {
  const m = NOTICE_DATE[which].exec(text);
  if (m === null) {
    return undefined;
  }
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(0);
  date.setUTCFullYear(y, mo - 1, d);
  const inCalendar =
    date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
  return inCalendar ? epochMs(date.getTime()) : undefined;
}

/** 9999-01-01T00:00:00Z: a later time, read late, would leave the years `toIso` writes. */
const MAX_EPOCH_MS = 253_370_764_800_000;

/** Milliseconds since the epoch, from 1970 to 9998; `undefined` for anything else. */
function epochMs(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value < MAX_EPOCH_MS
    ? value
    : undefined;
}

const dayOf = (ms: number): number => Math.floor(ms / DAY_MS) * DAY_MS;

/**
 * `BEGIN_DATE` and `END_DATE` are dates: 00:00:00 UTC of the day, or 23:59:59 for 1 148 of
 * the 1 319 ends of 2026-12-12, the date the text writes after `To:`. Which zone the date
 * is in is not stated, and the districts reach from American Samoa (UTC-11) to Guam
 * (UTC+10). So a start is read as the earliest instant its date can mean and an end as the
 * latest, and of the field and the
 * text's own date the earlier start and the later end are taken: 10 notices of 2026-12-12
 * say a later end in their text than in `END_DATE`. A warning is so never taken as ended,
 * or not yet begun, while it may be in force where it was written (invariant 1).
 */
export function noticeTimes(
  p: Json,
  text: string
): Pick<WarningObservation, "issued" | "validFrom" | "validUntil"> {
  const created = epochMs(p.CREATE_DATE);
  const begin = epochMs(p.BEGIN_DATE);
  const end = epochMs(p.END_DATE);
  const from = noticeDate(text, "From");
  const to = noticeDate(text, "To");
  const out: { issued?: string; validFrom?: string; validUntil?: string } = {};
  if (created !== undefined) {
    out.issued = toIso(created);
  }
  if (begin !== undefined) {
    out.validFrom = toIso(Math.min(dayOf(begin), from ?? Infinity) - EARLIEST_START_MS);
  }
  if (end !== undefined) {
    out.validUntil = toIso(Math.max(dayOf(end), to ?? -Infinity) + LATEST_END_MS);
  }
  return out;
}

function positive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * A text field with its character references decoded. The files encode each `&` twice
 * (`H &amp;amp; L Contracting`, 80 times on 2026-12-12), so references are decoded until none
 * is left, at most 3 times.
 */
function words(value: unknown): string | undefined {
  if (typeof value !== "string" || value.trim() === "") {
    return undefined;
  }
  let text = value;
  for (let i = 0; i < 3 && text.includes("&"); i += 1) {
    text = decodeHtml(text);
  }
  return text;
}

/** A source value as a reason names it: a scalar as written, anything else by its kind. */
function named(value: unknown): string {
  return typeof value === "object" && value !== null
    ? `a JSON ${Array.isArray(value) ? "array" : "object"}`
    : String(value);
}

function locate(geometry: unknown): Located {
  if (geometry === null || geometry === undefined) {
    return { geometry: [], unlocatedReason: "the source gave no geometry" };
  }
  return sourceGeometry(geojsonShapes(geometry), USCG_NAVCEN.serviceArea);
}

/**
 * One feature as an observation, or the reason it cannot be one. The key is `USCG-MSI-`,
 * `MSI_UID` and the year of `CREATE_DATE` in UTC: `MSI_UID` numbers notices across years
 * (58 created 2024-08-01, 60091 on 2026-12-09), and a key needs a year (plan §6.2).
 */
export function mapFeature(feature: unknown, link: string): WarningObservation | string {
  const p = isObject(feature) && isObject(feature.properties) ? feature.properties : undefined;
  if (!isObject(feature) || p === undefined) {
    return "a feature has no properties";
  }
  const uid = positive(p.MSI_UID);
  if (uid === undefined) {
    return `feature ${named(feature.id)} has no MSI_UID`;
  }
  if (p.STATUS !== "Approved") {
    return `MSI ${uid} has the status ${named(p.STATUS)}`;
  }
  const created = epochMs(p.CREATE_DATE);
  const year = created === undefined ? NaN : new Date(created).getUTCFullYear();
  const key = warningKey({ authority: "USCG", series: "MSI", number: uid, year });
  const title = words(p.TITLE);
  const description = words(p.DESCRIPTION);
  if (key === undefined || (title ?? description) === undefined) {
    return `MSI ${uid} has no ${key === undefined ? "creation date" : "text"}`;
  }
  const text = [title, description].filter((t) => t !== undefined).join("\n\n");
  const atu = positive(p.ATU);
  const optional = {
    hazard: words(p.SUB_CATEGORY),
    hazardDetail: words(p.TYPE),
    ...noticeTimes(p, text),
    area: atu === undefined ? undefined : `Coast Guard District ${atu}`,
    locality: words(p.WATERWAY_NAME)
  };
  return {
    key,
    authority: "USCG",
    identifier: `MSI # ${uid}`,
    kind: "local",
    text: { en: text },
    cancels: [],
    ...locate(feature.geometry),
    link,
    ...Object.fromEntries(Object.entries(optional).filter(([, v]) => v !== undefined))
  };
}

/** The notices of the files read, and the first reason the list is not whole. */
function mapFiles(read: readonly FileRead[]): {
  warnings: WarningObservation[];
  failure?: ReadFailure;
} {
  const byKey = new Map<string, WarningObservation>();
  const unmapped: string[] = [];
  let failure = read.find((f) => f.failure !== undefined)?.failure;
  for (const file of read) {
    for (const feature of file.features) {
      const mapped = mapFeature(feature, file.url);
      if (typeof mapped === "string") {
        unmapped.push(mapped);
      } else if (byKey.has(mapped.key)) {
        failure ??= {
          kind: "completenessMarker",
          detail: `${mapped.identifier} is listed twice; the files are of two runs`
        };
      } else {
        byKey.set(mapped.key, mapped);
      }
    }
  }
  if (failure === undefined && unmapped.length > 0) {
    failure = {
      kind: "unmappedItems",
      detail: `${unmapped.length} NAVCEN features not understood, first: ${unmapped[0]}`
    };
  }
  return { warnings: [...byKey.values()], ...(failure === undefined ? {} : { failure }) };
}

/**
 * Complete when the index lists every layer read, every file it names reads and ends as
 * `readFile` checks, every feature maps to one notice of its own, and the index read after
 * the files is the one read before. The files are rewritten layer by layer over about 75 s,
 * near the top of each hour, at a quarter past (the MSI user guide) and at other times
 * (11:50 UTC on 2026-12-12). The index is rewritten with each layer: polled every 10 s
 * through the run of 12:00, its Last-Modified followed the newest layer time to the second.
 * A read across a run mixes two runs, as one at 11:15 did, and a notice that moved between
 * two layers could be in neither (invariant 1). A file written less than a second before
 * the second index read, its layer's time not yet in the index, is not seen as a change.
 */
async function read(ctx: ReadContext): Promise<SourceRead> {
  const index = await readIndex(ctx);
  if (!index.ok) {
    return incomplete(USCG_NAVCEN.id, ctx.now(), index.failure);
  }
  const files = await readFiles(index.value.files, ctx);
  const mapped = mapFiles(files);
  let failure = index.value.problem ?? mapped.failure;
  if (failure === undefined) {
    const after = await fetchText(NAVCEN_INDEX_URL, ctx, "the NAVCEN file index");
    if (!after.ok) {
      failure = after.failure;
    } else if (after.body !== index.value.body) {
      failure = {
        kind: "completenessMarker",
        detail: "the NAVCEN file index changed during the read; the files may be of two runs"
      };
    }
  }
  return failure === undefined
    ? {
        outcome: "complete",
        sourceId: USCG_NAVCEN.id,
        at: toIso(ctx.now()),
        warnings: mapped.warnings
      }
    : incomplete(USCG_NAVCEN.id, ctx.now(), failure, mapped.warnings);
}

export const uscgNavcen: SourceAdapter = { descriptor: USCG_NAVCEN, read };
