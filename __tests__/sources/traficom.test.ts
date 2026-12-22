import { shapePositions } from "../../src/foundation/geometry";
import type { SourceRead, WarningObservation } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import { ADAPTERS } from "../../src/sources/registry";
import { mapFeature, TRAFICOM, traficom, traficomLayerUrl } from "../../src/sources/traficom";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { context, fixture, T0, traficomFetch } from "../helpers/make";

/** Against the read of 2026-12-06 recorded in fixtures/traficom/ (fixtures/README.md). */

interface Collection {
  features: { id: string; geometry: unknown; properties: Record<string, unknown> }[];
  numberMatched: number;
  numberReturned: number;
}

function recorded(layer: string): Collection {
  return JSON.parse(fixture(`traficom/2026-12-06/${layer}.json`)) as Collection;
}

function respond(body: unknown): Response {
  return new Response(JSON.stringify(body));
}

async function readWith(fetchImpl: typeof fetch): Promise<SourceRead> {
  return traficom.read(context(fetchImpl));
}

function byId(read: SourceRead, identifier: string): WarningObservation {
  const found = read.warnings.find((w) => w.identifier === identifier);
  if (found === undefined) {
    throw new Error(`${identifier} not in the read`);
  }
  return found;
}

describe("Traficom adapter on the recorded read", () => {
  test("is the registered Finnish source with its attribution and licence", () => {
    expect(ADAPTERS).toContain(traficom);
    expect(TRAFICOM).toMatchObject({
      id: "traficom",
      area: "Finland",
      licence: "CC BY 4.0",
      attribution: "Finnish Transport and Communications Agency Traficom"
    });
  });

  test("asks each layer once, for JSON in WGS 84", async () => {
    const urls: string[] = [];
    await readWith(
      traficomFetch((_layer, url) => {
        urls.push(url);
        return undefined;
      })
    );
    expect(urls).toEqual(
      ["navigational_warnings_p", "navigational_warnings_l", "navigational_warnings_a"].map(
        (layer) =>
          "https://julkinen.traficom.fi/inspirepalvelu/avoin/wfs?service=WFS&version=2.0.0" +
          `&request=GetFeature&typeNames=avoin:${layer}&outputFormat=application/json` +
          "&srsName=EPSG:4326&count=2000"
      )
    );
  });

  test("a complete read of the 11 warnings in force, all located by the source", async () => {
    const read = await readWith(traficomFetch());
    expect(read.outcome).toBe("complete");
    expect(read.at).toBe(toIso(T0));
    expect(read.warnings.map((w) => w.key).sort()).toEqual([
      "TRAFICOM-LC-572-2026",
      "TRAFICOM-LC-578-2026",
      "TRAFICOM-LC-652-2026",
      "TRAFICOM-LC-656-2026",
      "TRAFICOM-LC-657-2026",
      "TRAFICOM-LC-660-2026",
      "TRAFICOM-LC-664-2026",
      "TRAFICOM-VV-1-2026",
      "TRAFICOM-VV-121-2026",
      "TRAFICOM-VV-139-2026",
      "TRAFICOM-VV-146-2026"
    ]);
    const unlocated = read.warnings.filter(
      (w) => w.geometry.length === 0 || w.geometry.some((g) => g.provenance !== "source")
    );
    expect(unlocated).toEqual([]);
  });

  test("invariant 5: text, identifier and link are the source's own", async () => {
    const read = await readWith(traficomFetch());
    const feature = recorded("navigational_warnings_p").features[0];
    const w = byId(read, "urn:mrn:fin:navwarn:FI05:LC:2026:657");
    expect(w).toEqual({
      key: "TRAFICOM-LC-657-2026",
      authority: "Traficom",
      identifier: "urn:mrn:fin:navwarn:FI05:LC:2026:657",
      kind: "local",
      hazard: "Aids to navigation changes",
      hazardDetail: "RACON out of service",
      text: {
        en: feature?.properties.WARNINGINFORMATION_EN,
        fi: feature?.properties.WARNINGINFORMATION_FI,
        sv: feature?.properties.WARNINGINFORMATION_SV
      },
      issued: "2026-11-29T19:23:21.000Z",
      cancels: [],
      geometry: [
        { provenance: "source", shape: { type: "Point", coordinates: [26.953379, 60.353543] } }
      ],
      area: "Gulf of Finland",
      locality: "RANKIN KIVIKARI NORTHERN FAIRWAY",
      link:
        "https://julkinen.traficom.fi/inspirepalvelu/avoin/wfs?service=WFS&version=2.0.0" +
        "&request=GetFeature&typeNames=avoin:navigational_warnings_p" +
        "&featureID=navigational_warnings_p.1643&outputFormat=application/json&srsName=EPSG:4326"
    });
    expect(w.text.en).toContain("RACON IS OUT OF ORDER");
  });

  test("kinds and area shapes", async () => {
    const read = await readWith(traficomFetch());
    expect(byId(read, "urn:mrn:fin:navwarn:FI05:LC:2026:572").kind).toBe("coastal");
    const area = byId(read, "urn:mrn:fin:navwarn:FI05:VV:2026:146");
    expect(area.geometry.map((g) => g.shape.type)).toEqual(["Polygon"]);
    expect(area.kind).toBe("local");
  });

  // The point of LC 660/2026 is 1.63 minutes of longitude west of the position in its own
  // text; the other five agree to 0.05 minutes. With the axes swapped every offset would be
  // over 30 degrees.
  test("longitude comes first: each point lies beside the position written in its text", async () => {
    const read = await readWith(traficomFetch());
    const offsets: Record<string, number[]> = {};
    for (const w of read.warnings) {
      const shape = w.geometry[0]?.shape;
      const m = /(\d{2})-(\d{2}\.\d+)N (\d{2,3})-(\d{2}\.\d+)E/.exec(w.text.en ?? "");
      if (shape?.type !== "Point" || m === null) {
        continue;
      }
      const lon = Number(m[3]) + Number(m[4]) / 60;
      const lat = Number(m[1]) + Number(m[2]) / 60;
      offsets[w.key] = [
        Math.round((shape.coordinates[0] - lon) * 6000) / 100 + 0,
        Math.round((shape.coordinates[1] - lat) * 6000) / 100 + 0
      ];
    }
    expect(offsets).toEqual({
      "TRAFICOM-LC-572-2026": [0, 0],
      "TRAFICOM-LC-578-2026": [0.01, 0.01],
      "TRAFICOM-LC-656-2026": [0, 0],
      "TRAFICOM-LC-657-2026": [0, 0],
      "TRAFICOM-LC-660-2026": [-1.63, 0],
      "TRAFICOM-LC-664-2026": [-0.05, 0.04]
    });
  });
});

describe("Traficom adapter: incomplete reads (invariant 1)", () => {
  const cases: [
    string,
    (layer: string) => Response | Promise<Response> | undefined,
    string,
    string,
    number
  ][] = [
    [
      "an HTTP error on one layer",
      (layer) => (layer.endsWith("_a") ? new Response("busy", { status: 503 }) : undefined),
      "httpStatus",
      "HTTP 503 from navigational_warnings_a",
      6
    ],
    [
      "a truncated body",
      (layer) =>
        layer.endsWith("_p")
          ? new Response(fixture("traficom/2026-12-06/navigational_warnings_p.json").slice(0, 4000))
          : undefined,
      "parse",
      "navigational_warnings_p is not JSON",
      5
    ],
    [
      "an answer that is not a feature collection",
      (layer) => (layer.endsWith("_l") ? respond({ error: "ServiceException" }) : undefined),
      "parse",
      "navigational_warnings_l has no feature list",
      11
    ],
    [
      "fewer features than numberMatched",
      (layer) => {
        if (!layer.endsWith("_a")) {
          return undefined;
        }
        const all = recorded(layer);
        return respond({ ...all, features: all.features.slice(0, 2), numberReturned: 2 });
      },
      "completenessMarker",
      "navigational_warnings_a: read 2 of 5",
      8
    ],
    [
      "no numberMatched",
      (layer) => {
        if (!layer.endsWith("_p")) {
          return undefined;
        }
        const { numberMatched: _dropped, ...rest } = recorded(layer);
        return respond(rest);
      },
      "completenessMarker",
      "navigational_warnings_p: no numberMatched",
      11
    ],
    [
      "a feature returned twice in place of another",
      (layer) => {
        if (!layer.endsWith("_p")) {
          return undefined;
        }
        const all = recorded(layer);
        return respond({ ...all, features: [...all.features.slice(0, 5), all.features[0]] });
      },
      "completenessMarker",
      "navigational_warnings_p: a feature was returned twice",
      10
    ],
    [
      "a network failure",
      () => Promise.reject(new TypeError("fetch failed")),
      "network",
      "navigational_warnings_p: fetch failed",
      0
    ]
  ];

  test.each(cases)("%s", async (_name, override, kind, detail, kept) => {
    const read = await readWith(traficomFetch(override));
    expect(read).toMatchObject({ outcome: "incomplete", failure: { kind, detail } });
    expect(read.warnings).toHaveLength(kept);
  });

  test("an empty answer that claims more features is not a complete read", async () => {
    const read = await readWith(
      traficomFetch((layer) =>
        layer.endsWith("_p") ? respond({ ...recorded(layer), features: [] }) : undefined
      )
    );
    expect(read).toMatchObject({
      outcome: "incomplete",
      failure: { kind: "completenessMarker", detail: "navigational_warnings_p: read 0 of 6" }
    });
  });

  test("a changed layout: features that cannot be mapped make the read incomplete", async () => {
    const read = await readWith(
      traficomFetch((layer) => {
        if (!layer.endsWith("_p")) {
          return undefined;
        }
        const all = recorded(layer);
        const renamed = all.features.map((f, i) =>
          i < 2
            ? {
                ...f,
                properties: {
                  ...f.properties,
                  MESSAGESERIESIDENTIFIERINTEROPERABILITYIDENTIFIER: null
                }
              }
            : f
        );
        return respond({ ...all, features: renamed });
      })
    );
    expect(read).toMatchObject({
      outcome: "incomplete",
      failure: {
        kind: "unmappedItems",
        detail:
          "2 Traficom features not understood, first: feature navigational_warnings_p.1643 has no warning identifier"
      }
    });
    expect(read.warnings).toHaveLength(9);
  });

  test("after a complete read, every kind of failed read keeps all 11 warnings in force", async () => {
    const first = await readWith(traficomFetch());
    let state = applyRead(emptyState(), first, TRAFICOM);
    const failures: string[] = [];
    for (const [, override] of cases) {
      const failed = await traficom.read(context(traficomFetch(override), T0 + 60_000));
      failures.push(failed.outcome);
      state = applyRead(state, failed, TRAFICOM);
    }
    const emptyButIncomplete = await traficom.read(
      context(
        traficomFetch((layer) => respond({ ...recorded(layer), features: [] })),
        T0 + 120_000
      )
    );
    state = applyRead(state, emptyButIncomplete, TRAFICOM);
    expect([...failures, emptyButIncomplete.outcome]).toEqual(Array(8).fill("incomplete"));
    expect(projectAll(state, T0 + 120_000).map((w) => w.state.status)).toEqual(
      Array(11).fill("inForce")
    );
  });

  test("a complete read that no longer lists a warning withdraws that one only", async () => {
    let state = applyRead(emptyState(), await readWith(traficomFetch()), TRAFICOM);
    const later = await traficom.read(
      context(
        traficomFetch((layer) => {
          if (!layer.endsWith("_p")) {
            return undefined;
          }
          const all = recorded(layer);
          return respond({
            ...all,
            features: all.features.slice(1),
            numberMatched: 5,
            numberReturned: 5
          });
        }),
        T0 + 60_000
      )
    );
    expect(later.outcome).toBe("complete");
    state = applyRead(state, later, TRAFICOM);
    const ended = projectAll(state, T0 + 60_000).filter((w) => w.state.status !== "inForce");
    expect(ended.map((w) => [w.key, w.state])).toEqual([
      ["TRAFICOM-LC-657-2026", { status: "cancelled", reason: "withdrawn", at: toIso(T0 + 60_000) }]
    ]);
  });
});

describe("Traficom adapter: layers", () => {
  test("a layer with more features than one request returns is incomplete, not paged", async () => {
    let requests = 0;
    const read = await readWith(
      traficomFetch((layer) => {
        if (!layer.endsWith("_p")) {
          return undefined;
        }
        requests += 1;
        return respond({ ...recorded(layer), numberMatched: 2001 });
      })
    );
    expect(requests).toBe(1);
    expect(read).toMatchObject({
      outcome: "incomplete",
      failure: { detail: "navigational_warnings_p: read 6 of 2001" }
    });
    expect(read.warnings).toHaveLength(11);
  });

  test("a warning with features in two layers is one observation with both shapes", async () => {
    const point = recorded("navigational_warnings_p").features[0];
    const read = await readWith(
      traficomFetch((layer) => {
        if (!layer.endsWith("_l")) {
          return undefined;
        }
        const line = {
          ...point,
          id: "navigational_warnings_l.1",
          geometry: {
            type: "MultiLineString",
            coordinates: [
              [
                [26.9, 60.3],
                [27.0, 60.4]
              ]
            ]
          }
        };
        return respond({ features: [line], numberMatched: 1, numberReturned: 1 });
      })
    );
    expect(read.outcome).toBe("complete");
    expect(read.warnings).toHaveLength(11);
    const w = byId(read, "urn:mrn:fin:navwarn:FI05:LC:2026:657");
    expect(w.geometry.map((g) => g.shape.type)).toEqual(["Point", "LineString"]);
    expect(w.unlocatedReason).toBeUndefined();
  });

  test("invariant 5: two features of one warning in one layer give both texts, each once", async () => {
    const all = recorded("navigational_warnings_p");
    const [first] = all.features;
    const part = (n: number, en: string) => ({
      ...first,
      id: `navigational_warnings_p.9000${n}`,
      properties: { ...first?.properties, WARNINGINFORMATION_EN: en }
    });
    const own = String(first?.properties.WARNINGINFORMATION_EN);
    const features = [...all.features, part(1, "LIGHT UNLIT"), part(2, own)];
    const read = await readWith(
      traficomFetch((layer) =>
        layer.endsWith("_p") ? respond({ ...all, features, numberMatched: 8 }) : undefined
      )
    );
    const w = byId(read, "urn:mrn:fin:navwarn:FI05:LC:2026:657");
    expect([read.outcome, read.warnings.length, w.geometry.length, w.text]).toEqual([
      "complete",
      11,
      3,
      {
        en: `${own}\n\nLIGHT UNLIT`,
        fi: first?.properties.WARNINGINFORMATION_FI,
        sv: first?.properties.WARNINGINFORMATION_SV
      }
    ]);
  });

  test("invariant 5: a second layer's feature adds its languages and its text to the first layer's", async () => {
    const point = recorded("navigational_warnings_p").features[0];
    const read = await readWith(
      traficomFetch((layer) => {
        if (layer.endsWith("_p")) {
          const all = recorded(layer);
          const first = {
            ...point,
            properties: { ...point?.properties, WARNINGINFORMATION_SV: null }
          };
          return respond({ ...all, features: [first, ...all.features.slice(1)] });
        }
        if (!layer.endsWith("_l")) {
          return undefined;
        }
        const line = {
          ...point,
          id: "navigational_warnings_l.1",
          properties: { ...point?.properties, WARNINGINFORMATION_EN: "LATER LAYER TEXT" },
          geometry: null
        };
        return respond({ features: [line], numberMatched: 1, numberReturned: 1 });
      })
    );
    const w = byId(read, "urn:mrn:fin:navwarn:FI05:LC:2026:657");
    expect(w.text).toEqual({
      en: `${String(point?.properties.WARNINGINFORMATION_EN)}\n\nLATER LAYER TEXT`,
      fi: point?.properties.WARNINGINFORMATION_FI,
      sv: point?.properties.WARNINGINFORMATION_SV
    });
    // The point locates the warning; the reason the line was not used is kept.
    expect(w.geometry.map((g) => g.shape.type)).toEqual(["Point"]);
    expect(w.unlocatedReason).toBe("the source gave no geometry");
  });
});

describe("Traficom feature mapping (invariant 4)", () => {
  const feature = recorded("navigational_warnings_p").features[0] as Collection["features"][number];
  const map = (change: Record<string, unknown>, properties: Record<string, unknown> = {}) =>
    mapFeature(
      { ...feature, ...change, properties: { ...feature.properties, ...properties } },
      "navigational_warnings_p"
    );

  test("geometry with the axes swapped lies outside Finland and is not used; the warning is kept", () => {
    const swapped = map({
      geometry: { type: "MultiPoint", coordinates: [[60.353543, 26.953379]] }
    });
    expect(swapped).toMatchObject({
      key: "TRAFICOM-LC-657-2026",
      geometry: [],
      unlocatedReason: "the source's geometry lies outside its service area and was not used",
      text: { en: feature.properties.WARNINGINFORMATION_EN }
    });
  });

  test("missing or unreadable geometry leaves the warning unlocated with the reason", () => {
    const reasons = [
      { geometry: null },
      { geometry: { type: "GeometryCollection", geometries: [] } },
      { geometry: { type: "MultiPoint", coordinates: [] } },
      { geometry: { type: "MultiPoint", coordinates: [["26.9", "60.3"]] } },
      { geometry: { type: "Point", coordinates: 5 } },
      { geometry: { type: "LineString", coordinates: [[26.9, 60.3]] } },
      {
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [26.9, 60.3],
              [27, 60.3],
              [26.9, 60.3]
            ]
          ]
        }
      },
      { geometry: "POINT(26.9 60.3)" }
    ].map((change) => {
      const mapped = map(change);
      return typeof mapped === "string" ? mapped : [mapped.geometry.length, mapped.unlocatedReason];
    });
    expect(reasons).toEqual([
      [0, "the source gave no geometry"],
      ...Array(7).fill([0, "the source's geometry could not be read"])
    ]);
  });

  test("every GeoJSON geometry type becomes single shapes inside the service area", () => {
    const ring = [
      [26.9, 60.3],
      [27, 60.3],
      [27, 60.4],
      [26.9, 60.3]
    ];
    const types = [
      { type: "Point", coordinates: [26.9, 60.3] },
      { type: "LineString", coordinates: ring },
      { type: "MultiLineString", coordinates: [ring, ring] },
      { type: "Polygon", coordinates: [ring] },
      { type: "MultiPolygon", coordinates: [[ring], [ring]] }
    ].map((geometry) => {
      const mapped = map({ geometry });
      return typeof mapped === "string"
        ? mapped
        : mapped.geometry.map((g) => `${g.shape.type}:${shapePositions(g.shape).length}`);
    });
    expect(types).toEqual([
      ["Point:1"],
      ["LineString:4"],
      ["LineString:4", "LineString:4"],
      ["Polygon:4"],
      ["Polygon:4", "Polygon:4"]
    ]);
  });

  test("a feature that cannot be identified or has no text is not mapped", () => {
    const id = "urn:mrn:fin:navwarn:FI05:LC:2026:657";
    expect([
      mapFeature(null, "p"),
      mapFeature({ id: "x" }, "p"),
      map({}, { MESSAGESERIESIDENTIFIERINTEROPERABILITYIDENTIFIER: "657/2026" }),
      map({}, { MESSAGESERIESIDENTIFIERWARNINGNUMBER: 658 }),
      map({}, { MESSAGESERIESIDENTIFIERYEAR: 2025 }),
      map(
        {},
        {
          MESSAGESERIESIDENTIFIERINTEROPERABILITYIDENTIFIER: "urn:mrn:fin:navwarn:FI05:LC:2026:0",
          MESSAGESERIESIDENTIFIERWARNINGNUMBER: 0
        }
      ),
      map({}, { WARNINGINFORMATION_EN: " ", WARNINGINFORMATION_FI: null, WARNINGINFORMATION_SV: 5 })
    ]).toEqual([
      "a feature has no properties",
      "a feature has no properties",
      "feature navigational_warnings_p.1643 has no warning identifier",
      `${id} disagrees with its number and year fields`,
      `${id} disagrees with its number and year fields`,
      "urn:mrn:fin:navwarn:FI05:LC:2026:0 has no usable number",
      `${id} has no text`
    ]);
  });

  test("optional fields: one language, Finnish names, other kinds, odd feature id and time", () => {
    const mapped = map(
      { id: "not a/feature id" },
      {
        WARNINGINFORMATION_EN: null,
        WARNINGINFORMATION_SV: null,
        NAVWARNTYPEGENERAL_EN: null,
        WARNINGINFORMATIONNAVWARNTYPEDETAILS_EN: "",
        GENERALAREALOCATIONNAME_EN: null,
        LOCALITYLOCATIONNAME_EN: null,
        LOCALITYLOCATIONNAME_FI: null,
        PUBLICATIONTIME: "29.11.2026",
        MESSAGESERIESIDENTIFIERWARNINGTYPE: "NAVAREA Navigational Warning"
      }
    );
    if (typeof mapped === "string") {
      throw new Error(mapped);
    }
    expect(Object.keys(mapped.text)).toEqual(["fi"]);
    expect(mapped).toMatchObject({ kind: "navarea", area: "Suomenlahti" });
    expect(
      Object.keys(mapped).filter((k) =>
        ["hazard", "hazardDetail", "issued", "locality"].includes(k)
      )
    ).toEqual([]);
    expect(mapped.link).toBe(traficomLayerUrl("navigational_warnings_p"));
    const kinds = ["Sub-Area Navigational Warning", "Something new", 7].map((type) => {
      const m = map({}, { MESSAGESERIESIDENTIFIERWARNINGTYPE: type });
      return typeof m === "string" ? m : m.kind;
    });
    expect(kinds).toEqual(["subarea", "other", "other"]);
  });
});
