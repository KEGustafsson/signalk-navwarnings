import fs from "fs";
import path from "path";
import fc from "fast-check";
import type { SourceRead, WarningObservation } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import {
  mapFeature,
  NAVCEN_INDEX_URL,
  NAVCEN_LAYERS,
  navcenFileUrl,
  noticeDate,
  noticeTimes,
  USCG_NAVCEN,
  uscgNavcen
} from "../../src/sources/navcen";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { context, fixture } from "../helpers/make";

/** Against the read of 2026-12-12 recorded in fixtures/uscg-navcen/ (fixtures/README.md). */

const DIR = "uscg-navcen/2026-12-12";
/** 2026-12-12T11:16:18Z, when the recorded read began. */
const READ_AT = Date.UTC(2026, 11, 12, 11, 16, 18);
const BASE = "https://navcen.uscg.gov/sites/default/files/msi/";

interface Feature {
  type: "Feature";
  id: number;
  geometry: { type: string; coordinates: unknown } | null;
  properties: Record<string, unknown>;
}

interface Collection {
  type: "FeatureCollection";
  features: Feature[];
  properties?: Record<string, unknown>;
}

type Index = Record<string, { counter: number; timestamp: number }>;

const FILES = fs
  .readdirSync(path.resolve(__dirname, "..", "..", "fixtures", DIR))
  .filter((f) => f.endsWith(".geojson"))
  .sort();

function recorded(file: string): Collection {
  return JSON.parse(fixture(`${DIR}/${file}`)) as Collection;
}

function recordedIndex(): Index {
  return JSON.parse(fixture(`${DIR}/fileIndexNew.json`)) as Index;
}

const ALL: { file: string; feature: Feature }[] = FILES.flatMap((file) =>
  recorded(file).features.map((feature) => ({ file, feature }))
);

function respond(body: unknown): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body));
}

/**
 * A fetch that answers from the recording, unless `override` answers first. `name` is the
 * file asked for, `fileIndexNew.json` for the index; `call` counts the index requests.
 */
function navcenFetch(
  override: (name: string, call: number) => Response | undefined = () => undefined
): typeof fetch & { urls: string[] } {
  const urls: string[] = [];
  let indexCalls = 0;
  const impl = (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    urls.push(url);
    const name = url.startsWith(BASE) ? url.slice(BASE.length) : url;
    if (name === "fileIndexNew.json") {
      indexCalls += 1;
    }
    const answer = override(name, indexCalls);
    if (answer !== undefined) {
      return answer;
    }
    return name === "fileIndexNew.json" || FILES.includes(name)
      ? new Response(fixture(`${DIR}/${name}`))
      : new Response("<html>Page not found</html>", { status: 404 });
  }) as typeof fetch & { urls: string[] };
  impl.urls = urls;
  return impl;
}

async function readWith(fetchImpl: typeof fetch, signal?: AbortSignal): Promise<SourceRead> {
  return uscgNavcen.read(context(fetchImpl, READ_AT, signal));
}

function byUid(read: SourceRead, uid: number): WarningObservation {
  const found = read.warnings.find((w) => w.identifier === `MSI # ${uid}`);
  if (found === undefined) {
    throw new Error(`MSI ${uid} not in the read`);
  }
  return found;
}

function featureOf(uid: number): { file: string; feature: Feature } {
  const found = ALL.find((f) => f.feature.properties.MSI_UID === uid);
  if (found === undefined) {
    throw new Error(`MSI ${uid} not recorded`);
  }
  return found;
}

describe("USCG NAVCEN adapter on the recorded read", () => {
  test("names its authority, licence and service area", () => {
    expect(USCG_NAVCEN).toMatchObject({
      id: "uscg-navcen",
      attribution: "U.S. Coast Guard Navigation Center (NAVCEN)",
      licence: "terms not stated by the service",
      licenceUrl: "https://navcen.uscg.gov/msi",
      serviceArea: [-180, -20, 180, 75]
    });
    expect(USCG_NAVCEN.area).toContain("aids-to-navigation discrepancies and changes are not read");
  });

  test("asks the index, each file it names once, then the index again", async () => {
    const fetchImpl = navcenFetch();
    await readWith(fetchImpl);
    const index = recordedIndex();
    const named = NAVCEN_LAYERS.flatMap((layer) =>
      Array.from({ length: index[`${layer}_`]?.counter ?? 0 }, (_, i) =>
        navcenFileUrl(layer, i + 1)
      )
    );
    expect(fetchImpl.urls[0]).toBe(NAVCEN_INDEX_URL);
    expect(fetchImpl.urls[fetchImpl.urls.length - 1]).toBe(NAVCEN_INDEX_URL);
    expect(fetchImpl.urls.slice(1, -1).sort()).toEqual(named.sort());
    expect(named).toHaveLength(29);
    // The layers with a counter of 0 are not asked for: bridgeLine_1 answers 404.
    expect(fetchImpl.urls).not.toContain(navcenFileUrl("bridgeLine", 1));
  });

  test("a complete read of the 1 319 notices; 1 318 located by the source, 1 not", async () => {
    const read = await readWith(navcenFetch());
    expect(read.outcome).toBe("complete");
    expect(read.at).toBe(toIso(READ_AT));
    expect(read.warnings).toHaveLength(1319);
    expect(new Set(read.warnings.map((w) => w.key)).size).toBe(1319);
    const problems = read.warnings.flatMap((w) => {
      const p: string[] = [];
      if (w.authority !== "USCG" || !/^MSI # [1-9]\d*$/.test(w.identifier)) {
        p.push(`${w.key}: identifier ${w.identifier}`);
      }
      if (!/^USCG-MSI-[1-9]\d*-20\d\d$/.test(w.key) || w.kind !== "local") {
        p.push(`${w.key}: key or kind`);
      }
      if ((w.text.en ?? "").trim() === "" || !w.link.startsWith(BASE)) {
        p.push(`${w.key}: text or link`);
      }
      if (w.geometry.some((g) => g.provenance !== "source")) {
        p.push(`${w.key}: geometry not from the source`);
      }
      return p;
    });
    expect(problems).toEqual([]);
    const unlocated = read.warnings
      .filter((w) => w.geometry.length === 0)
      .map((w) => [w.identifier, w.unlocatedReason]);
    // MSIB 59003, Sector Honolulu's port zone, is a MultiPolygon whose longitudes run past
    // -180 to -197.02, which is no GeoJSON longitude.
    expect(unlocated).toEqual([["MSI # 59003", "the source's geometry could not be read"]]);
  });

  test("invariant 5: text, identifier and link are the source's own", async () => {
    const read = await readWith(navcenFetch());
    const { feature } = featureOf(58);
    const p = feature.properties;
    expect(byUid(read, 58)).toEqual({
      key: "USCG-MSI-58-2024",
      authority: "USCG",
      identifier: "MSI # 58",
      kind: "local",
      hazard: "Hazards To Navigation",
      hazardDetail: "Shoaling Reported",
      text: { en: `${String(p.TITLE)}\n\n${String(p.DESCRIPTION)}` },
      issued: "2024-08-01T16:21:29.000Z",
      validFrom: "2024-07-31T10:00:00.000Z",
      validUntil: "2029-07-06T12:00:00.000Z",
      cancels: [],
      geometry: [
        {
          provenance: "source",
          shape: { type: "Point", coordinates: [-74.29487999999998, 39.47413000000006] }
        }
      ],
      area: "Coast Guard District 5",
      locality: "Little Egg Inlet",
      link: "https://navcen.uscg.gov/sites/default/files/msi/hazNav_1.geojson"
    });
    expect(byUid(read, 58).text.en).toContain("39-28-26.868N/074-17-41.568W");
  });

  test("character references, which the files encode twice, are decoded in the text", async () => {
    const read = await readWith(navcenFetch());
    const texts = read.warnings.map((w) => w.text.en ?? "");
    expect([
      texts.filter((t) => /&(?:amp|lt|gt|quot|#\d+);/.test(t)).length,
      texts.filter((t) => t.includes("H & L Contracting")).length > 0,
      byUid(read, 59502).text.en
    ]).toEqual([0, true, expect.stringContaining("district=8&subdistrict=r,g")]);
  });

  test("lines, areas and the MultiPolygon keep their shapes", async () => {
    const read = await readWith(navcenFetch());
    const types = (uid: number): string[] => byUid(read, uid).geometry.map((g) => g.shape.type);
    const line = ALL.find((f) => f.file === "hazNavLine_1.geojson")?.feature.properties.MSI_UID;
    const area = ALL.find((f) => f.file === "hazNavPoly_1.geojson")?.feature.properties.MSI_UID;
    expect(types(line as number)).toEqual(["LineString"]);
    expect(types(area as number)).toEqual(["Polygon"]);
    const multi = ALL.filter((f) => f.feature.geometry?.type === "MultiPolygon").map(
      (f) => f.feature.properties.MSI_UID
    );
    expect(multi).toEqual([59003]);
  });

  test("longitude comes first: each point is at its DECIMAL_LONGITUDE and DECIMAL_LATITUDE", async () => {
    const read = await readWith(navcenFetch());
    const off: string[] = [];
    let points = 0;
    for (const { feature } of ALL) {
      const p = feature.properties;
      const shape = byUid(read, p.MSI_UID as number).geometry[0]?.shape;
      if (shape?.type !== "Point") {
        continue;
      }
      points += 1;
      const [lon, lat] = shape.coordinates;
      if (
        Math.abs(lon - (p.DECIMAL_LONGITUDE as number)) > 1e-6 ||
        Math.abs(lat - (p.DECIMAL_LATITUDE as number)) > 1e-6
      ) {
        off.push(String(p.MSI_UID));
      }
    }
    expect(points).toBe(755);
    expect(off).toEqual([]);
  });

  test("times: a start no later than BEGIN_DATE at UTC+14, an end no earlier than END_DATE at UTC-12", async () => {
    const read = await readWith(navcenFetch());
    const early: string[] = [];
    for (const { feature } of ALL) {
      const p = feature.properties;
      const w = byUid(read, p.MSI_UID as number);
      const from = Date.parse(w.validFrom ?? "");
      const until = Date.parse(w.validUntil ?? "");
      if (!(from <= (p.BEGIN_DATE as number) - 14 * 3_600_000)) {
        early.push(`${String(p.MSI_UID)} starts late`);
      }
      if (!(until >= (p.END_DATE as number) + 12 * 3_600_000)) {
        early.push(`${String(p.MSI_UID)} ends early`);
      }
    }
    expect(early).toEqual([]);
  });

  test("the later end of END_DATE and the text's To: date, and the earlier start", async () => {
    const read = await readWith(navcenFetch());
    // END_DATE 2026-12-15T23:59:59Z; the text says "To: 2027-05-14".
    expect(byUid(read, 58471).validUntil).toBe("2027-05-15T12:00:00.000Z");
    // END_DATE 2026-12-31T00:00:00Z, the date its text gives after To:.
    expect(byUid(read, 350).validUntil).toBe("2027-01-01T12:00:00.000Z");
    // BEGIN_DATE 2026-11-02; the text says "From: 2026-11-01".
    expect(byUid(read, 57674).validFrom).toBe("2026-10-31T10:00:00.000Z");
    // The text says "To: Until Further Notice": END_DATE alone.
    expect(byUid(read, 52511).validUntil).toBe("2027-01-02T12:00:00.000Z");
  });

  test("a layer file that was not rewritten keeps its notices, ended by END_DATE", async () => {
    // spaceOps_1 was last written on 2026-11-25; its one notice ended before the read.
    const read = await readWith(navcenFetch());
    const uid = recorded("spaceOps_1.geojson").features[0]?.properties.MSI_UID as number;
    expect(Date.parse(byUid(read, uid).validUntil ?? "")).toBeLessThan(READ_AT);
    let state = applyRead(emptyState(), read, USCG_NAVCEN);
    state = applyRead(state, read, USCG_NAVCEN);
    const w = projectAll(state, READ_AT).find((x) => x.identifier === `MSI # ${uid}`);
    expect(w?.state.status).toBe("expired");
  });
});

/** The recorded index with `edit` applied, indented 4 as the server writes it: the adapter
 *  compares the index read before and after the files byte for byte. */
function index(edit: (i: Index) => void): string {
  const i = recordedIndex();
  edit(i);
  return JSON.stringify(i, null, 4);
}

const HAZNAV = recorded("hazNav_1.geojson");

describe("USCG NAVCEN adapter: incomplete reads (invariant 1)", () => {
  const cases: [string, (name: string, call: number) => Response | undefined, string, string][] = [
    [
      "an HTTP error on the index",
      (name) => (name === "fileIndexNew.json" ? new Response("busy", { status: 503 }) : undefined),
      "httpStatus",
      "HTTP 503 from the NAVCEN file index"
    ],
    [
      "an index that is not JSON",
      (name) => (name === "fileIndexNew.json" ? respond("<html>maintenance</html>") : undefined),
      "parse",
      "the NAVCEN file index is not JSON"
    ],
    [
      "an index entry with no file count",
      (name) =>
        name === "fileIndexNew.json"
          ? respond(index((i) => (i.hazNav_ = { timestamp: 1 } as unknown as Index[string])))
          : undefined,
      "parse",
      "the NAVCEN file index gives hazNav_ no file count"
    ],
    [
      "an index that does not list a layer read",
      (name) =>
        name === "fileIndexNew.json" ? respond(index((i) => delete i.marEventPoly_)) : undefined,
      "completenessMarker",
      "the NAVCEN file index does not list marEventPoly_"
    ],
    [
      "an index that lists a layer twice, with and without its underscore",
      (name) =>
        name === "fileIndexNew.json"
          ? respond(index((i) => (i.hazNav = { counter: 0, timestamp: 1 })))
          : undefined,
      "completenessMarker",
      "the NAVCEN file index lists hazNav, a layer it lists already"
    ],
    [
      "an index that lists a layer not known",
      (name) =>
        name === "fileIndexNew.json"
          ? respond(index((i) => (i.dredging_ = { counter: 1, timestamp: 1 })))
          : undefined,
      "completenessMarker",
      "the NAVCEN file index lists dredging_, a layer not known"
    ],
    [
      "a layer of more files than read",
      (name) =>
        name === "fileIndexNew.json"
          ? respond(index((i) => (i.hazNav_ = { counter: 21, timestamp: 1 })))
          : undefined,
      "completenessMarker",
      "hazNav has 21 files, more than 20"
    ],
    [
      "an HTTP error on one file",
      (name) =>
        name === "marConPoly_1.geojson" ? new Response("busy", { status: 503 }) : undefined,
      "httpStatus",
      "HTTP 503 from marConPoly_1.geojson"
    ],
    [
      "a truncated file",
      (name) =>
        name === "bridge_1.geojson"
          ? respond(fixture(`${DIR}/bridge_1.geojson`).slice(0, 300_000))
          : undefined,
      "parse",
      "bridge_1.geojson is not JSON"
    ],
    [
      "a file that is not a FeatureCollection",
      (name) =>
        name === "msib_1.geojson"
          ? respond({ error: { code: 400, message: "Invalid query" } })
          : undefined,
      "parse",
      "msib_1.geojson is not a FeatureCollection"
    ],
    [
      "the last file cut at the server's limit",
      (name) =>
        name === "hazNav_1.geojson"
          ? respond({ ...HAZNAV, properties: { exceededTransferLimit: true } })
          : undefined,
      "completenessMarker",
      "hazNav_1.geojson is cut at the server's limit and is the last of 1 files"
    ],
    [
      "the last file cut, the limit named at the top of the answer",
      (name) =>
        name === "marCon_1.geojson"
          ? respond({
              ...recorded(name),
              features: recorded(name).features.slice(0, 10),
              exceededTransferLimit: true
            })
          : undefined,
      "completenessMarker",
      "marCon_1.geojson is cut at the server's limit and is the last of 1 files"
    ],
    [
      "a file the index counts that holds no notice",
      (name) => (name === "marCon_1.geojson" ? respond({ ...HAZNAV, features: [] }) : undefined),
      "completenessMarker",
      "marCon_1.geojson holds no notice, though the index counts it"
    ],
    [
      "a file whole while the index names more",
      (name) =>
        name === "fileIndexNew.json"
          ? respond(index((i) => (i.hazNav_ = { counter: 2, timestamp: 1 })))
          : undefined,
      "completenessMarker",
      "hazNav_1.geojson is whole but the index names 2 files"
    ],
    [
      "a notice in two layers",
      (name) =>
        name === "misc_1.geojson"
          ? respond({
              ...recorded("misc_1.geojson"),
              features: [...recorded("misc_1.geojson").features, HAZNAV.features[0]]
            })
          : undefined,
      "completenessMarker",
      "MSI # 58 is listed twice; the files are of two runs"
    ],
    [
      "an index that changed during the read",
      (name, call) =>
        name === "fileIndexNew.json" && call === 2
          ? respond(index((i) => (i.hazNav_ = { counter: 1, timestamp: 1797077717 })))
          : undefined,
      "completenessMarker",
      "the NAVCEN file index changed during the read; the files may be of two runs"
    ],
    [
      "an HTTP error on the index read after the files",
      (name, call) =>
        name === "fileIndexNew.json" && call === 2
          ? new Response("busy", { status: 502 })
          : undefined,
      "httpStatus",
      "HTTP 502 from the NAVCEN file index"
    ]
  ];

  test.each(cases)("%s", async (_label, override, kind, detail) => {
    const read = await readWith(navcenFetch(override));
    expect(read).toMatchObject({ outcome: "incomplete", failure: { kind, detail } });
  });

  // [case, the index as sent, the layer whose notices the read cannot have]
  test.each<[string, (i: Index) => void, string | undefined]>([
    [
      "an index entry with no file count",
      (i) => (i.hazNav_ = { timestamp: 1 } as unknown as Index[string]),
      "hazNav"
    ],
    ["an index that does not list a layer read", (i) => delete i.marEventPoly_, "marEventPoly"],
    [
      "an index that lists a layer not known",
      (i) => (i.dredging_ = { counter: 1, timestamp: 1 }),
      undefined
    ],
    [
      "an index that lists a layer twice, the second time with no file",
      (i) => (i.hazNav = { counter: 0, timestamp: 1 }),
      undefined
    ],
    [
      "a layer of more files than read",
      (i) => (i.hazNav_ = { counter: 21, timestamp: 1 }),
      undefined
    ]
  ])("%s keeps the notices of every other layer", async (_label, edit, lost) => {
    const good = await readWith(navcenFetch());
    const read = await readWith(
      navcenFetch((name) => (name === "fileIndexNew.json" ? respond(index(edit)) : undefined))
    );
    expect(read.outcome).toBe("incomplete");
    expect(read.warnings.map((w) => w.key).sort()).toEqual(
      good.warnings
        .filter((w) => lost === undefined || !w.link.endsWith(`/${lost}_1.geojson`))
        .map((w) => w.key)
        .sort()
    );
  });

  test("a failed file keeps the notices of every other file", async () => {
    const read = await readWith(
      navcenFetch((name) =>
        name === "marConPoly_1.geojson" ? new Response("", { status: 404 }) : undefined
      )
    );
    expect(read.outcome).toBe("incomplete");
    expect(read.warnings).toHaveLength(1319 - recorded("marConPoly_1.geojson").features.length);
  });

  test("a notice not Approved, or without MSI_UID, is not mapped and the others are kept", async () => {
    const changed = HAZNAV.features.map((f, i) => {
      if (i === 0) {
        return { ...f, properties: { ...f.properties, STATUS: "Cancelled" } };
      }
      return i === 1 ? { ...f, properties: { ...f.properties, MSI_UID: null } } : f;
    });
    const read = await readWith(
      navcenFetch((name) =>
        name === "hazNav_1.geojson" ? respond({ ...HAZNAV, features: changed }) : undefined
      )
    );
    expect(read).toMatchObject({
      outcome: "incomplete",
      failure: {
        kind: "unmappedItems",
        detail: "2 NAVCEN features not understood, first: MSI 58 has the status Cancelled"
      }
    });
    expect(read.warnings).toHaveLength(1317);
  });

  test("a feature whose id or status is a JSON object is named by its kind, not mapped", () => {
    expect([
      mapFeature({ id: { toString: null }, properties: {} }, "u"),
      mapFeature({ properties: { MSI_UID: 5, STATUS: { toString: null } } }, "u"),
      mapFeature({ id: [1], properties: {} }, "u"),
      mapFeature({ id: 7, properties: { MSI_UID: 5, STATUS: null } }, "u")
    ]).toEqual([
      "feature a JSON object has no MSI_UID",
      "MSI 5 has the status a JSON object",
      "feature a JSON array has no MSI_UID",
      "MSI 5 has the status null"
    ]);
  });

  test("a read stopped by the plugin is incomplete", async () => {
    const stop = new AbortController();
    stop.abort();
    const read = await readWith(navcenFetch(), stop.signal);
    expect(read).toMatchObject({ outcome: "incomplete", failure: { kind: "stopped" } });
  });

  test("after a complete read, every kind of failed read keeps all 1 319 notices", async () => {
    const first = await readWith(navcenFetch());
    let state = applyRead(emptyState(), first, USCG_NAVCEN);
    const outcomes: string[] = [];
    for (const [, override] of cases) {
      const failed = await uscgNavcen.read(context(navcenFetch(override), READ_AT + 60_000));
      outcomes.push(failed.outcome);
      state = applyRead(state, failed, USCG_NAVCEN);
    }
    expect(outcomes).toEqual(Array(cases.length).fill("incomplete"));
    const withdrawn = projectAll(state, READ_AT + 60_000).filter(
      (w) => w.state.status === "cancelled"
    );
    expect(withdrawn).toEqual([]);
    expect(projectAll(state, READ_AT + 60_000)).toHaveLength(1319);
  });

  test("a complete read that no longer lists a notice withdraws that one only", async () => {
    let state = applyRead(emptyState(), await readWith(navcenFetch()), USCG_NAVCEN);
    const later = await uscgNavcen.read(
      context(
        navcenFetch((name) =>
          name === "hazNav_1.geojson"
            ? respond({ ...HAZNAV, features: HAZNAV.features.slice(1) })
            : undefined
        ),
        READ_AT + 60_000
      )
    );
    expect(later.outcome).toBe("complete");
    state = applyRead(state, later, USCG_NAVCEN);
    const ended = projectAll(state, READ_AT + 60_000).filter((w) => w.state.status === "cancelled");
    expect(ended.map((w) => [w.key, w.state])).toEqual([
      [
        "USCG-MSI-58-2024",
        { status: "cancelled", reason: "withdrawn", at: toIso(READ_AT + 60_000) }
      ]
    ]);
  });
});

describe("USCG NAVCEN adapter: a layer of several files", () => {
  test("files cut at the server's limit, then one that is not, read as one layer", async () => {
    const half = Math.floor(HAZNAV.features.length / 2);
    const read = await readWith(
      navcenFetch((name) => {
        switch (name) {
          case "fileIndexNew.json":
            return respond(index((i) => (i.hazNav_ = { counter: 2, timestamp: 1 })));
          case "hazNav_1.geojson":
            return respond({
              ...HAZNAV,
              features: HAZNAV.features.slice(0, half),
              properties: { exceededTransferLimit: true }
            });
          case "hazNav_2.geojson":
            return respond({ ...HAZNAV, features: HAZNAV.features.slice(half) });
          default:
            return undefined;
        }
      })
    );
    expect(read.outcome).toBe("complete");
    expect(read.warnings).toHaveLength(1319);
    expect(byUid(read, 58).link).toBe(navcenFileUrl("hazNav", 1));
  });
});

describe("USCG NAVCEN notice dates", () => {
  const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const leap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const daysIn = (y: number, m: number): number => (m === 2 && leap(y) ? 29 : (DAYS[m - 1] ?? 0));
  const pad = (n: number, padded: boolean): string =>
    padded ? String(n).padStart(2, "0") : String(n);

  test("property: a date written after From: or To:, padded or not, reads back", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1970, max: 9998 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 31 }),
        fc.boolean(),
        fc.constantFrom<"From" | "To">("From", "To"),
        fc.string({ maxLength: 20 }).map((s) => s.replace(/(From|To):/g, "")),
        (y, m, dRaw, padded, which, before) => {
          const d = Math.min(dRaw, daysIn(y, m));
          const text = `${before} ${which}: ${y}-${pad(m, padded)}-${pad(d, padded)} ---`;
          const date = new Date(0);
          date.setUTCFullYear(y, m - 1, d);
          return noticeDate(text, which) === date.getTime();
        }
      ),
      { numRuns: 500 }
    );
  });

  test("property: a day past the month's end, a 13th month, or a three-digit day is no date", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1970, max: 9998 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 9 }),
        (y, m, extra) =>
          noticeDate(`To: ${y}-${m}-${daysIn(y, m) + extra}`, "To") === undefined &&
          noticeDate(`To: ${y}-13-${extra}`, "To") === undefined &&
          noticeDate(`To: ${y}-${m}-${extra}05`, "To") === undefined
      ),
      { numRuns: 300 }
    );
  });

  test("property: the times read never start after BEGIN_DATE nor end before END_DATE", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 253_300_000_000_000 }),
        fc.integer({ min: 0, max: 253_300_000_000_000 }),
        fc.option(fc.integer({ min: 1970, max: 9998 })),
        (begin, end, textYear) => {
          const text =
            textYear === null ? "no dates" : `From: ${textYear}-01-01 To: ${textYear}-12-31`;
          const t = noticeTimes({ BEGIN_DATE: begin, END_DATE: end }, text);
          const from = Date.parse(t.validFrom ?? "");
          const until = Date.parse(t.validUntil ?? "");
          return from <= begin - 14 * 3_600_000 && until >= end + 12 * 3_600_000;
        }
      ),
      { numRuns: 500 }
    );
  });

  test("a time that is not a number since the epoch is not used", () => {
    expect(noticeTimes({ BEGIN_DATE: "2026-12-01", END_DATE: null, CREATE_DATE: -1 }, "")).toEqual(
      {}
    );
    expect(
      mapFeature(
        { type: "Feature", properties: { MSI_UID: 5, STATUS: "Approved", TITLE: "x" } },
        "u"
      )
    ).toBe("MSI 5 has no creation date");
  });
});
