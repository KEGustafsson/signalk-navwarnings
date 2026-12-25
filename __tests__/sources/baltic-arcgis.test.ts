import fc from "fast-check";
import { shapePositions } from "../../src/foundation/geometry";
import type { SourceRead, WarningObservation } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import type { SourceAdapter } from "../../src/sources/adapter";
import { PAGE } from "../../src/sources/arcgis";
import {
  LTSA_LT,
  ltsaLt,
  mapTableRow,
  TRANSPORDIAMET_EE,
  transpordiametEe
} from "../../src/sources/baltic-arcgis";
import { sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { readIdentifier } from "../../src/text/identifier";
import { context, fixture } from "../helpers/make";

/**
 * Against the reads of 2026-12-12 11:18 UTC recorded in fixtures/ltsa-lt/ and
 * fixtures/transpordiamet-ee/ (fixtures/README.md).
 */
const READ_AT = Date.UTC(2026, 11, 12, 11, 18, 43);
const LT_DIR = "ltsa-lt/2026-12-12";
const EE_DIR = "transpordiamet-ee/2026-12-12";
const LT_BASE =
  "https://hydro.eltsa.lt/arcgis/rest/services/Hosted/MaritimeWarnings_LT/FeatureServer";

type Json = Record<string, unknown>;
interface Request {
  readonly layer: string;
  readonly kind: "count" | "rows";
  readonly url: string;
}
type Override = (request: Request) => Response | undefined;

function requestOf(url: string): Request {
  const layer = /\/(\d+)\/query\?/.exec(url)?.[1] ?? "";
  return { layer, kind: /returnCountOnly=true/.test(url) ? "count" : "rows", url };
}

function fileOf(dir: string, r: Request): string {
  if (r.kind === "count") {
    return `${dir}/${r.layer}.count.json`;
  }
  return `${dir}/${r.layer}.${/f=geojson/.test(r.url) ? "geojson" : "json"}`;
}

/**
 * A fetch that answers from the recorded read in `dir`, unless `override` answers first. A
 * page after `objectid>N` has the recorded rows past `N`, as the server answers it.
 */
function arcgisFetch(dir: string, override: Override = () => undefined, urls?: string[]) {
  return (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    urls?.push(url);
    const r = requestOf(url);
    const after = /objectid%3E(\d+)/.exec(url)?.[1];
    if (after !== undefined && r.kind === "rows") {
      const body = recorded(dir, fileOf(dir, r).slice(dir.length + 1));
      const id = (f: Json): number => Number(((f.attributes ?? f.properties) as Json).objectid);
      return json({ ...body, features: body.features.filter((f) => id(f) > Number(after)) });
    }
    return override(r) ?? new Response(fixture(fileOf(dir, r)));
  }) as typeof fetch;
}

function recorded(dir: string, file: string): Json & { features: Json[] } {
  return JSON.parse(fixture(`${dir}/${file}`)) as Json & { features: Json[] };
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body));
}

/** The table of `dir` with `change` applied to its rows; the count follows unless told. */
function table(dir: string, file: string, change: (rows: Json[]) => Json[]): Json {
  const body = recorded(dir, file);
  return { ...body, features: change(body.features) };
}

function attrs(row: Json): Json {
  return row.attributes as Json;
}

function withRow(rows: Json[], n: number, patch: Json): Json[] {
  return rows.map((r) =>
    attrs(r).warning_number === n ? { ...r, attributes: { ...attrs(r), ...patch } } : r
  );
}

async function read(
  adapter: SourceAdapter,
  dir: string,
  override?: Override,
  urls?: string[]
): Promise<SourceRead> {
  return adapter.read(context(arcgisFetch(dir, override, urls), READ_AT));
}

function byKey(r: SourceRead, key: string): WarningObservation {
  const found = r.warnings.find((w) => w.key === key);
  if (found === undefined) {
    throw new Error(`${key} not in the read`);
  }
  return found;
}

/** Table rows patched in `ee`/`lt`, the count kept. */
function patchedTable(dir: string, tableLayer: string, change: (rows: Json[]) => Json[]): Override {
  return (r) =>
    r.layer === tableLayer && r.kind === "rows"
      ? json(table(dir, `${tableLayer}.json`, change))
      : undefined;
}

/** Every geometry layer answers no feature, with a count of 0. */
const NO_GEOMETRY: Override = (r) => {
  if (r.layer === "3" || r.layer === "4") {
    return undefined;
  }
  return r.kind === "count"
    ? json({ count: 0 })
    : json({ type: "FeatureCollection", features: [] });
};

describe("the two descriptors", () => {
  test("name their authority and state that the services give no terms", () => {
    expect([LTSA_LT, TRANSPORDIAMET_EE].map((d) => [d.id, d.attribution, d.licence])).toEqual([
      [
        "ltsa-lt",
        "Lithuanian Transport Safety Administration (LTSA)",
        "terms not stated by the service"
      ],
      [
        "transpordiamet-ee",
        "Estonian Transport Administration (Transpordiamet)",
        "terms not stated by the service"
      ]
    ]);
    expect(ltsaLt.descriptor).toBe(LTSA_LT);
    expect(transpordiametEe.descriptor).toBe(TRANSPORDIAMET_EE);
  });
});

describe("LTSA on the recorded read", () => {
  test("asks the count, then the rows in force, then each layer's count and rows in WGS 84", async () => {
    const urls: string[] = [];
    await read(ltsaLt, LT_DIR, undefined, urls);
    const ids = recorded(LT_DIR, "3.json").features.map((f) => `'${String(attrs(f).globalid)}'`);
    const inList = encodeURIComponent(`warn_globalid IN (${ids.join(",")})`);
    const rows = "&outFields=*&orderByFields=objectid&resultRecordCount=1000";
    expect(urls).toEqual([
      `${LT_BASE}/3/query?where=status%3D2&returnCountOnly=true&f=json`,
      `${LT_BASE}/3/query?where=status%3D2${rows}&f=json`,
      ...[0, 1, 2].flatMap((l) => [
        `${LT_BASE}/${l}/query?where=${inList}&returnCountOnly=true&f=json`,
        `${LT_BASE}/${l}/query?where=${inList}${rows}&outSR=4326&f=geojson`
      ])
    ]);
  });

  test("a complete read of the 10 warnings in force, each located by the source", async () => {
    const r = await read(ltsaLt, LT_DIR);
    expect(r.outcome).toBe("complete");
    expect(r.at).toBe(toIso(READ_AT));
    expect(r.warnings.map((w) => w.identifier)).toEqual([
      "LITHUANIAN NAV WARN 040/25",
      "LITHUANIAN NAV WARN 063(P)/25",
      "LITHUANIAN NAV WARN 021(P)/26",
      "LITHUANIAN NAV WARN 075(P)/26",
      "LITHUANIAN NAV WARN 086(P)/26",
      "LITHUANIAN NAV WARN 087(T)/26",
      "LITHUANIAN NAV WARN 089(T)/26",
      "LITHUANIAN NAV WARN 092/26",
      "LITHUANIAN NAV WARN 094(T)/26",
      "LITHUANIAN NAV WARN 095/26"
    ]);
    const faults = r.warnings.flatMap((w) => [
      ...(readIdentifier(w.identifier)?.key === w.key ? [] : [`${w.identifier}: key ${w.key}`]),
      ...(w.text.en === undefined || w.text.lt === undefined ? [`${w.key}: text`] : []),
      ...(w.geometry.length > 0 && w.geometry.every((g) => g.provenance === "source")
        ? []
        : [`${w.key}: geometry`]),
      ...(w.unlocatedReason === undefined ? [] : [`${w.key}: ${w.unlocatedReason}`]),
      ...(/^https:\/\/hydro\.eltsa\.lt\/.*\/3\/query\?where=objectid%3D\d+&outFields=\*&f=json$/.test(
        w.link
      )
        ? []
        : [`${w.key}: link ${w.link}`])
    ]);
    expect(faults).toEqual([]);
  });

  test("invariant 5: 092/26 keeps its text, authority, number and link", async () => {
    const r = await read(ltsaLt, LT_DIR);
    expect(byKey(r, "LITHUANIANNAVWARN-92-2026")).toEqual({
      key: "LITHUANIANNAVWARN-92-2026",
      authority: "LITHUANIAN NAV WARN",
      identifier: "LITHUANIAN NAV WARN 092/26",
      kind: "coastal",
      text: {
        en:
          // As sent: its CR LF line endings, and the line break it ends with, are kept.
          "SEAPORT OF KLAIPEDA – RADAR BEACON\n" +
          "1. A RADAR BEACON, RACON MO(P), HAS BEEN REMOVED\r\n" +
          "FROM POSITION 55-43.86N 021-02.91E.\n" +
          "2. A RADAR BEACON, RACON MO(P), HAS BEEN ESTABLISHED\r\n" +
          "ON THE “ĮPLAUKOS PIRMINIS” (0008.1, C3335) ISO.R.3S,\r\n" +
          "IN POSITION 55-43.50N 21-05.95E.\n" +
          "\r\n" +
          "CANCEL LITHUANIAN NAV WARN 074(T)/26.\r\n",
        lt: expect.stringMatching(/^KLAIPĖDOS JŪRŲ UOSTAS – RADIOLOKACINIS ATSAKIKLIS\n/)
      },
      issued: "2026-12-02T00:00:00.000Z",
      cancels: ["LITHUANIANNAVWARN-T-74-2026"],
      geometry: [
        { provenance: "source", shape: { type: "Point", coordinates: expect.any(Array) } }
      ],
      area: "SOUTH-EASTERN BALTIC",
      link: `${LT_BASE}/3/query?where=objectid%3D1584&outFields=*&f=json`
    });
  });

  test("longitude comes first: 092/26 lies at the position its text gives, 55-43.50N 21-05.95E", async () => {
    const r = await read(ltsaLt, LT_DIR);
    const [lon, lat] = shapePositions(byKey(r, "LITHUANIANNAVWARN-92-2026").geometry[0]!.shape)[0]!;
    expect(Math.abs(lon - (21 + 5.95 / 60))).toBeLessThan(0.01);
    expect(Math.abs(lat - (55 + 43.5 / 60))).toBeLessThan(0.01);
  });

  test("the series in comments keys as the text cites it; a cancel time in the text ends 094(T)/26", async () => {
    const r = await read(ltsaLt, LT_DIR);
    expect(byKey(r, "LITHUANIANNAVWARN-P-21-2026").cancels).toEqual([
      "LITHUANIANNAVWARN-P-76-2025"
    ]);
    expect(byKey(r, "LITHUANIANNAVWARN-95-2026").cancels).toEqual(["LITHUANIANNAVWARN-T-76-2026"]);
    expect(byKey(r, "LITHUANIANNAVWARN-T-94-2026").validUntil).toBe("2026-12-09T15:00:00.000Z");
  });

  test("an end on 9999-12-31 is one that the store reads back", async () => {
    // Before the fix `+010000-01-01`, for which each start refused all that was stored.
    const change = (rows: Json[]) => withRow(rows, 95, { date_to: Date.UTC(9999, 11, 31) });
    const r = await read(ltsaLt, LT_DIR, patchedTable(LT_DIR, "3", change));
    expect(byKey(r, "LITHUANIANNAVWARN-95-2026").validUntil).toBe("9999-12-31T23:59:59.999Z");
  });
});

describe("Transpordiamet on the recorded read", () => {
  test("a complete read of the 11 warnings in force, each located by the source", async () => {
    const r = await read(transpordiametEe, EE_DIR);
    expect(r.outcome).toBe("complete");
    expect(r.warnings.map((w) => `${w.key} ${w.kind}`)).toEqual([
      "ESTONIANNAVWARN-165-2026 local",
      "ESTONIANNAVWARN-181-2026 local",
      "ESTONIANNAVWARN-184-2026 local",
      "ESTONIANNAVWARN-189-2026 local",
      "ESTONIANNAVWARN-188-2026 coastal",
      "ESTONIANNAVWARN-194-2026 local",
      "ESTONIANNAVWARN-196-2026 local",
      "ESTONIANNAVWARN-199-2026 local",
      "ESTONIANNAVWARN-201-2026 local",
      "ESTONIANNAVWARN-203-2026 coastal",
      "ESTONIANNAVWARN-202-2026 local"
    ]);
    const shapes = r.warnings.map((w) => w.geometry.map((g) => `${g.provenance} ${g.shape.type}`));
    expect(shapes.map((s) => s.length)).toEqual([2, 1, 1, 1, 4, 1, 3, 6, 8, 1, 2]);
    expect(shapes.flat().every((s) => s.startsWith("source "))).toBe(true);
    expect(r.warnings.filter((w) => w.unlocatedReason !== undefined)).toEqual([]);
  });

  test("invariant 5: 203/26 keeps its texts, the radio text among them, and its end", async () => {
    const r = await read(transpordiametEe, EE_DIR);
    const w = byKey(r, "ESTONIANNAVWARN-203-2026");
    expect(w.identifier).toBe("ESTONIAN NAV WARN 203/26");
    expect(w.area).toBe("Gulf of Finland");
    expect(Object.keys(w.text).sort()).toEqual(["en", "en-x-radio", "et"]);
    expect(w.text["en-x-radio"]).toBe(
      "GULF OF FINLAND\n15-17 DEC\n06:00-14:00 UTC DAILY\nFIRING PRACTICE AREA 4B\nCENTRED 59-38N 026-22E\n" +
        "FIRING EXERCISES IN PROGRESS\nSHIPPING IN AREA PROHIBITED\nSTANDING BY VHF CH 61\nCANCEL 171400 UTC DEC"
    );
    expect(w.text.en).toMatch(
      /^Firing exercises\nGulf of Finland\n\nFiring exercises are taking place/
    );
    expect(w.issued).toBe("2026-12-12T06:00:00.000Z");
    expect(w.validUntil).toBe("2026-12-17T14:00:00.000Z");
    expect(byKey(r, "ESTONIANNAVWARN-201-2026").validUntil).toBe("2026-12-17T15:00:00.000Z");
  });
});

describe("plan §6.2: keys shared with the Sjöfartsverket NAVTEX page of 2026-12-12", () => {
  test("LITHUANIAN NAV WARN 092/26, ESTONIAN NAV WARN 188/26 and 203/26 are one warning each", async () => {
    const page = fixture("sjofartsverket/2026-12-12/Navtex.html");
    const sjofartsverket = await sjofartsverketNavtex.read(
      context((async () => new Response(page)) as unknown as typeof fetch, READ_AT)
    );
    const keys = new Set(sjofartsverket.warnings.map((w) => w.key));
    const lt = await read(ltsaLt, LT_DIR);
    const ee = await read(transpordiametEe, EE_DIR);
    const shared = [...lt.warnings, ...ee.warnings].map((w) => w.key).filter((k) => keys.has(k));
    expect(shared.sort()).toEqual([
      "ESTONIANNAVWARN-188-2026",
      "ESTONIANNAVWARN-203-2026",
      "LITHUANIANNAVWARN-92-2026"
    ]);
  });
});

describe("invariant 4: unlocated warnings keep their text and say why", () => {
  test("with no geometry from the source, 092/26 is placed from its text, labelled as parsed", async () => {
    const r = await read(ltsaLt, LT_DIR, NO_GEOMETRY);
    expect(r.outcome).toBe("complete");
    const w = byKey(r, "LITHUANIANNAVWARN-92-2026");
    expect(w.geometry.map((g) => [g.provenance, g.shape.type])).toEqual([
      ["parsed", "Point"],
      ["parsed", "Point"]
    ]);
    const spans = w.geometry.map((g) =>
      g.provenance === "parsed" ? w.text.en!.slice(g.span.start, g.span.end) : ""
    );
    expect(spans.join(" | ")).toContain("55-43.50N 21-05.95E");
    expect(w.unlocatedReason).toBe("the source gave no geometry for it");
  });

  test("040/25 has no position in its text and is kept unlocated with both reasons", async () => {
    const r = await read(ltsaLt, LT_DIR, NO_GEOMETRY);
    const w = byKey(r, "LITHUANIANNAVWARN-40-2025");
    expect(w.geometry).toEqual([]);
    expect(w.unlocatedReason).toBe(
      "the source gave no geometry for it; the text gives no position"
    );
    expect(w.text.en).toContain("GNSS INTERFERENCE");
  });

  test("geometry_exists 1 with a text position: parsed shapes and no reason", async () => {
    const r = await read(
      ltsaLt,
      LT_DIR,
      (req) =>
        patchedTable(LT_DIR, "3", (rows) => withRow(rows, 92, { geometry_exists: 1 }))(req) ??
        NO_GEOMETRY(req)
    );
    const w = byKey(r, "LITHUANIANNAVWARN-92-2026");
    expect(w.geometry).toHaveLength(2);
    expect(w.unlocatedReason).toBeUndefined();
    const gnss = byKey(r, "LITHUANIANNAVWARN-40-2025");
    expect(gnss.unlocatedReason).toBe(
      "the source gave no geometry for it; the text gives no position"
    );
  });

  test("geometry_exists 1 and no text position: the source's statement is the reason", async () => {
    const r = await read(
      ltsaLt,
      LT_DIR,
      (req) =>
        patchedTable(LT_DIR, "3", (rows) => withRow(rows, 40, { geometry_exists: 1 }))(req) ??
        NO_GEOMETRY(req)
    );
    expect(byKey(r, "LITHUANIANNAVWARN-40-2025").unlocatedReason).toBe(
      "the source states no position for it; the text gives no position"
    );
  });

  test("Estonia: the radio text is read for a position first, the web text otherwise", async () => {
    const r = await read(transpordiametEe, EE_DIR, NO_GEOMETRY);
    const langs = (key: string): string[] =>
      byKey(r, key).geometry.map((g) => (g.provenance === "parsed" ? g.span.lang : "source"));
    expect([langs("ESTONIANNAVWARN-203-2026"), langs("ESTONIANNAVWARN-181-2026")]).toEqual([
      ["en-x-radio"],
      ["en"]
    ]);
    // 181/26 writes `59°42.09′N, 026°30.33′E`.
    const [lon, lat] = shapePositions(byKey(r, "ESTONIANNAVWARN-181-2026").geometry[0]!.shape)[0]!;
    expect([lon, lat]).toEqual([26 + 30.33 / 60, 59 + 42.09 / 60]);
    expect(byKey(r, "ESTONIANNAVWARN-196-2026")).toMatchObject({
      geometry: [],
      unlocatedReason: "the source gave no geometry for it; the text gives no position"
    });
  });

  test("an empty geometry or one outside the service area is not used and is named", async () => {
    const points = recorded(LT_DIR, "0.geojson");
    const moved =
      (geometry: unknown): Override =>
      (req) =>
        req.layer === "0" && req.kind === "rows"
          ? json({ ...points, features: points.features.map((f) => ({ ...f, geometry })) })
          : undefined;
    const empty = await read(ltsaLt, LT_DIR, moved(null));
    expect(byKey(empty, "LITHUANIANNAVWARN-92-2026")).toMatchObject({
      unlocatedReason: "a shape of the source's geometry is empty"
    });
    const away = await read(ltsaLt, LT_DIR, moved({ type: "Point", coordinates: [55.72, 21.1] }));
    const w = byKey(away, "LITHUANIANNAVWARN-92-2026");
    expect(w.geometry.every((g) => g.provenance === "parsed")).toBe(true);
    expect(w.unlocatedReason).toMatch(
      /^the source's geometry lies outside its service area and was not used/
    );
    expect(away.outcome).toBe("complete");
  });
});

describe("invariant 1: a read that is not provably the whole list is incomplete", () => {
  const cases: [string, Override, string, string][] = [
    [
      "the count answers 503",
      (r) =>
        r.layer === "3" && r.kind === "count" ? new Response("", { status: 503 }) : undefined,
      "httpStatus",
      "HTTP 503 from ltsa-lt layer 3 count"
    ],
    [
      "the rows answer 500",
      (r) => (r.layer === "3" && r.kind === "rows" ? new Response("", { status: 500 }) : undefined),
      "httpStatus",
      "HTTP 500 from ltsa-lt layer 3"
    ],
    [
      "an error at HTTP 200",
      (r) =>
        r.layer === "3" && r.kind === "rows"
          ? json({ error: { code: 400, message: "Failed to execute query." } })
          : undefined,
      "parse",
      "ltsa-lt layer 3 answered an error: Failed to execute query."
    ],
    [
      "a truncated body",
      (r) =>
        r.layer === "3" && r.kind === "rows"
          ? new Response(fixture(`${LT_DIR}/3.json`).slice(0, 5000))
          : undefined,
      "parse",
      "ltsa-lt layer 3 is not JSON"
    ],
    [
      "no feature list",
      (r) => (r.layer === "3" && r.kind === "rows" ? json({ fields: [] }) : undefined),
      "parse",
      "ltsa-lt layer 3 has no feature list"
    ],
    [
      "no count",
      (r) => (r.layer === "3" && r.kind === "count" ? json({ total: 10 }) : undefined),
      "completenessMarker",
      "ltsa-lt layer 3: no count"
    ],
    [
      "a count over the rows",
      (r) => (r.layer === "3" && r.kind === "count" ? json({ count: 11 }) : undefined),
      "completenessMarker",
      "ltsa-lt layer 3: read 10 of 11"
    ],
    [
      "a count under the rows",
      (r) => (r.layer === "3" && r.kind === "count" ? json({ count: 9 }) : undefined),
      "completenessMarker",
      "ltsa-lt layer 3: read 10 of 9"
    ],
    [
      "rows held back",
      (r) =>
        r.layer === "3" && r.kind === "rows"
          ? json({ ...recorded(LT_DIR, "3.json"), exceededTransferLimit: true })
          : undefined,
      "completenessMarker",
      "ltsa-lt layer 3: the server held rows back"
    ],
    [
      "a row twice",
      patchedTable(LT_DIR, "3", (rows) => rows.map((x, i) => (i === 1 ? rows[0]! : x))),
      "completenessMarker",
      "ltsa-lt layer 3: a row without an objectid of its own"
    ],
    [
      "a layer answers 502",
      (r) => (r.layer === "2" && r.kind === "rows" ? new Response("", { status: 502 }) : undefined),
      "httpStatus",
      "HTTP 502 from ltsa-lt layer 2"
    ],
    [
      "a layer's count disagrees",
      (r) => (r.layer === "1" && r.kind === "count" ? json({ count: 2 }) : undefined),
      "completenessMarker",
      "ltsa-lt layer 1: read 1 of 2"
    ],
    [
      "a layer holds features back",
      (r) =>
        r.layer === "2" && r.kind === "rows"
          ? json({ ...recorded(LT_DIR, "2.geojson"), properties: { exceededTransferLimit: true } })
          : undefined,
      "completenessMarker",
      "ltsa-lt layer 2: the server held rows back"
    ]
  ];

  test.each(cases)("%s", async (_name, override, kind, detail) => {
    const r = await read(ltsaLt, LT_DIR, override);
    expect(r.outcome === "incomplete" ? r.failure : r.outcome).toEqual({ kind, detail });
  });

  test("a layer that fails leaves the warnings with their text and the reason", async () => {
    const r = await read(ltsaLt, LT_DIR, (req) =>
      req.layer === "2" && req.kind === "rows" ? new Response("", { status: 502 }) : undefined
    );
    expect(r.warnings).toHaveLength(10);
    const w = byKey(r, "LITHUANIANNAVWARN-T-87-2026");
    expect(w.text.en).toContain("MAINTENANCE DREDGING");
    expect(w.unlocatedReason).toMatch(
      /^the source's geometry was not read: HTTP 502 from ltsa-lt layer 2/
    );
  });

  const unmapped: [string, (rows: Json[]) => Json[], string][] = [
    [
      "a row not in force",
      (rows) => withRow(rows, 95, { status: 3 }),
      "ltsa-lt row 1587 has status 3, not 2"
    ],
    [
      "a comment that is no series",
      (rows) => withRow(rows, 95, { comments: "SEE CHART" }),
      'ltsa-lt row 1587: 95: its comments "SEE CHART" are not a series'
    ],
    [
      "a row without date_from",
      (rows) => withRow(rows, 95, { date_from: null }),
      "ltsa-lt row 1587: 95 has no date_from to take its year from"
    ],
    [
      "a row without its number",
      (rows) => withRow(rows, 95, { warning_number: null }),
      "ltsa-lt row 1587: it has no warning number"
    ],
    [
      "a globalid that is no GUID",
      (rows) => withRow(rows, 95, { globalid: "{x') OR 1=1 --}" }),
      "ltsa-lt row 1587 has no globalid"
    ],
    [
      "a row without text",
      (rows) =>
        withRow(rows, 95, {
          ntfct_title_eng: null,
          ntfct_text_eng: null,
          ntfct_title_lt: null,
          ntfct_text_lt: " "
        }),
      "ltsa-lt row 1587: LITHUANIAN NAV WARN 095/26 has no text"
    ],
    // A safe integer past the last date threw when written as ISO, and the read lost every row.
    [
      "a date_to past the last date",
      (rows) => withRow(rows, 95, { date_to: 8640000000000001 }),
      "ltsa-lt row 1587: LITHUANIAN NAV WARN 095/26 has a date_to that is no time"
    ],
    [
      "a date_to that is no number",
      (rows) => withRow(rows, 95, { date_to: "2026-12-31" }),
      "ltsa-lt row 1587: LITHUANIAN NAV WARN 095/26 has a date_to that is no time"
    ],
    [
      "a date_from past the last date",
      (rows) => withRow(rows, 95, { date_from: -8640000000000001 }),
      "ltsa-lt row 1587: 95 has no date_from to take its year from"
    ],
    [
      "two rows with one key",
      (rows) => withRow(rows, 95, { warning_number: 92, comments: null, date_from: 1796169600000 }),
      "LITHUANIAN NAV WARN 092/26 is listed twice"
    ]
  ];

  test.each(unmapped)(
    "%s: kept out of the key list, and the read is incomplete",
    async (_name, change, first) => {
      const r = await read(ltsaLt, LT_DIR, patchedTable(LT_DIR, "3", change));
      expect(r.outcome === "incomplete" ? r.failure : r.outcome).toEqual({
        kind: "unmappedItems",
        detail: `1 rows not understood, first: ${first}`
      });
      expect(r.warnings).toHaveLength(9);
    }
  );
});

describe("paging by objectid", () => {
  const N = PAGE + 500;
  const row = (i: number): Json => ({
    attributes: {
      objectid: i,
      warning_number: i,
      status: 2,
      date_from: Date.UTC(2026, 5, 1),
      date_to: null,
      comments: null,
      geometry_exists: 1,
      ntfct_title_eng: `WARNING ${i}`,
      ntfct_text_eng: "NO POSITION.",
      globalid: `{${String(i).padStart(8, "0")}-0000-0000-0000-000000000000}`
    }
  });

  /** A table of `N` rows that pages by `objectid>`; `drop` deletes a row once the first page is read. */
  function paging(drop?: number, ignoreAfter = false): { fetch: typeof fetch; wheres: string[] } {
    const wheres: string[] = [];
    let rows = Array.from({ length: N }, (_, i) => row(i + 1));
    const answer = (url: string): Response => {
      const r = requestOf(url);
      const where = decodeURIComponent(/where=([^&]*)/.exec(url)?.[1] ?? "");
      if (r.layer !== "3") {
        return r.kind === "count"
          ? json({ count: 0 })
          : json({ type: "FeatureCollection", features: [] });
      }
      if (r.kind === "count") {
        return json({ count: rows.length });
      }
      wheres.push(where);
      const after = ignoreAfter ? 0 : Number(/objectid>(\d+)/.exec(where)?.[1] ?? 0);
      const page = rows.filter((x) => Number(attrs(x).objectid) > after).slice(0, PAGE);
      if (drop !== undefined) {
        rows = rows.filter((x) => attrs(x).objectid !== drop);
      }
      return json({ features: page, exceededTransferLimit: page.length === PAGE });
    };
    return {
      fetch: (async (input: Parameters<typeof fetch>[0]) => answer(String(input))) as typeof fetch,
      wheres
    };
  }

  test(`${N} rows in force are read over two pages and complete`, async () => {
    const p = paging();
    const r = await ltsaLt.read(context(p.fetch, READ_AT));
    expect(r.outcome).toBe("complete");
    expect(new Set(r.warnings.map((w) => w.key)).size).toBe(N);
    expect(p.wheres).toEqual(["status=2", `(status=2) AND objectid>${PAGE}`]);
  });

  test("a row of the first page deleted after it is read loses no other row", async () => {
    // Paged by offset, row 1001 would move to offset 999 and be skipped while the count held.
    const r = await ltsaLt.read(context(paging(5).fetch, READ_AT));
    expect(r.outcome).toBe("complete");
    expect(r.warnings).toHaveLength(N);
  });

  test("a row of the second page deleted after the count makes the read incomplete", async () => {
    const r = await ltsaLt.read(context(paging(PAGE + 200).fetch, READ_AT));
    expect(r.outcome === "incomplete" ? r.failure.detail : r.outcome).toBe(
      `ltsa-lt layer 3: read ${N - 1} of ${N}`
    );
    expect(r.warnings).toHaveLength(N - 1);
  });

  test("a server that ignores the objectid filter repeats a page and is caught", async () => {
    const r = await ltsaLt.read(context(paging(undefined, true).fetch, READ_AT));
    expect(r.outcome === "incomplete" ? r.failure.detail : r.outcome).toBe(
      "ltsa-lt layer 3: a row without an objectid of its own"
    );
  });
});

describe("identifiers and ends from the row", () => {
  const base: Json = {
    objectid: 1,
    status: 2,
    globalid: "{A00628E1-FEE1-4424-A948-2C1B3AC5BE16}",
    ntfct_text_eng: "NO POSITION."
  };

  test("property: the written identifier reads back as the warning's key, in the year of date_from", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 999 }),
        fc.constantFrom(null, "(T)", "(P)", "T)"),
        fc.integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2099, 11, 31, 21) }),
        (number, comments, from) => {
          const w = mapTableRow(
            "ltsa-lt",
            { ...base, warning_number: number, comments, date_from: from },
            READ_AT
          );
          const id = typeof w === "string" ? undefined : readIdentifier(w.identifier);
          return (
            typeof w !== "string" &&
            id?.key === w.key &&
            id.year === new Date(from + 2 * 3_600_000).getUTCFullYear() &&
            id.series === (comments === null ? undefined : comments.replace(/[()]/g, ""))
          );
        }
      )
    );
  });

  test("property: an end is never before date_to, and a date_to at midnight lasts that day", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2030, 0, 1) }),
        fc.boolean(),
        fc.integer({ min: 0, max: 30 }),
        fc.integer({ min: 0, max: 23 }),
        (to, midnight, day, hour) => {
          const dateTo = midnight ? to - (to % 86_400_000) : to;
          const text = `X.\nCANCEL THIS MSG ${String(day + 1).padStart(2, "0")}${String(hour).padStart(2, "0")}00 UTC DEC 26.`;
          const w = mapTableRow(
            "ltsa-lt",
            {
              ...base,
              warning_number: 5,
              date_from: Date.UTC(2026, 11, 1),
              date_to: dateTo,
              ntfct_text_eng: text
            },
            READ_AT
          );
          const until = typeof w === "string" ? NaN : Date.parse(w.validUntil ?? "");
          const textEnd = Date.UTC(2026, 11, day + 1, hour);
          return until >= Math.max(textEnd, midnight ? dateTo + 86_400_000 : dateTo);
        }
      )
    );
  });

  test("Lithuania's 64(T)/26: date_to of 2026-10-04 00:00 and a text end the next day", () => {
    const w = mapTableRow(
      "ltsa-lt",
      {
        ...base,
        warning_number: 64,
        comments: "(T)",
        date_from: Date.UTC(2026, 9, 1),
        date_to: Date.UTC(2026, 9, 4),
        ntfct_text_eng: "SAILING RACE.<br>\r\nCANCEL THIS MSG 050000 UTC OCT 26."
      },
      READ_AT
    );
    expect(typeof w === "string" ? w : [w.identifier, w.validUntil]).toEqual([
      "LITHUANIAN NAV WARN 064(T)/26",
      "2026-10-05T00:00:00.000Z"
    ]);
  });

  test("an Estonian area code is named; an unknown one is kept as written", () => {
    const at = (area_eng: string): unknown => {
      const w = mapTableRow(
        "transpordiamet-ee",
        { ...base, warning_number: 3, date_from: Date.UTC(2026, 0, 2), area_eng },
        READ_AT
      );
      return typeof w === "string" ? w : w.area;
    };
    expect([at("lii"), at("xyz")]).toEqual(["Gulf of Riga", "xyz"]);
  });
});
