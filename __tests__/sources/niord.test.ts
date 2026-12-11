import { shapePositions, type Position } from "../../src/foundation/geometry";
import type { SourceRead, WarningObservation } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import { NIORD, NIORD_URL, mapMessage, niord } from "../../src/sources/niord";
import { ADAPTERS } from "../../src/sources/registry";
import { SJOFARTSVERKET_NAVTEX, sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { traficom } from "../../src/sources/traficom";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { context, fixture } from "../helpers/make";

/** Against the list read on 2026-12-07 01:43 UTC, recorded in fixtures/niord/. */

const READ_AT = Date.UTC(2026, 11, 7, 1, 43);
const BODY = fixture("niord/2026-12-07/messages.json");
type Message = Record<string, unknown> & { id: string; parts: Record<string, unknown>[] };
const recorded = (): Message[] => JSON.parse(BODY) as Message[];

function answering(
  body: string | (() => Promise<Response>) | unknown[],
  urls: string[] = []
): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    urls.push(String(input));
    if (typeof body === "function") {
      return body();
    }
    return new Response(typeof body === "string" ? body : JSON.stringify(body));
  }) as typeof fetch;
}

async function readWith(
  body: string | (() => Promise<Response>) | unknown[],
  nowMs = READ_AT
): Promise<SourceRead> {
  return niord.read(context(answering(body), nowMs));
}

function warning(read: SourceRead, key: string): WarningObservation {
  const found = read.warnings.find((w) => w.key === key);
  if (found === undefined) {
    throw new Error(`${key} not in the read`);
  }
  return found;
}

function message(shortId: string): Message {
  const found = recorded().find((m) => m.shortId === shortId);
  if (found === undefined) {
    throw new Error(`${shortId} not in the fixture`);
  }
  return found;
}

/** `message` with the geometry of its first part replaced. */
function withGeometry(m: Message, geometry: unknown): Message {
  const [first, ...rest] = m.parts;
  return { ...m, parts: [{ ...first, geometry }, ...rest] };
}

function mapped(m: unknown): WarningObservation {
  const result = mapMessage(m, READ_AT);
  if (result === null || typeof result === "string") {
    throw new Error(`not mapped: ${String(result)}`);
  }
  return result;
}

describe("Niord adapter on the recorded list", () => {
  test("is registered after Traficom, off by default like every source, and asks one list", async () => {
    expect(ADAPTERS.slice(0, 3)).toEqual([traficom, niord, sjofartsverketNavtex]);
    expect(NIORD).toMatchObject({
      id: "niord-dk",
      attribution: "Danish Emergency Management Agency (Beredskabsstyrelsen)",
      licence: "CC BY 4.0",
      licenceUrl: "https://creativecommons.org/licenses/by/4.0/"
    });
    const urls: string[] = [];
    await niord.read(context(answering(BODY, urls), READ_AT));
    expect(urls).toEqual([
      "https://niord.dma.dk/rest/public/v1/messages?mainType=NW&lang=en&dateFormat=ISO_8601"
    ]);
    expect(NIORD_URL).toBe(urls[0]);
  });

  test("a complete read of the 26 numbered warnings, each located by the source", async () => {
    const read = await readWith(BODY);
    expect(read.outcome).toBe("complete");
    const kinds = read.warnings.map((w) => w.kind);
    expect([kinds.filter((k) => k === "coastal").length, kinds.length]).toEqual([8, 26]);
    expect(new Set(read.warnings.map((w) => w.key)).size).toBe(26);
    const notSource = read.warnings.filter(
      (w) =>
        w.geometry.length === 0 ||
        w.unlocatedReason !== undefined ||
        w.geometry.some((g) => g.provenance !== "source")
    );
    expect(notSource.map((w) => w.key)).toEqual([]);
    const all = recorded();
    expect(
      all.filter((m) => (m.messageSeries as { seriesId: string }).seriesId === "dma-fe")
    ).toHaveLength(9);
    expect(all).toHaveLength(35);
  });

  test("keys: coastal warnings as DANISH NAV WARN nnn/yy, local warnings in a series of their own", async () => {
    const read = await readWith(BODY);
    expect(warning(read, "DANISHNAVWARN-473-2026")).toMatchObject({
      authority: "DANISH NAV WARN",
      identifier: "NW-473-26",
      kind: "coastal"
    });
    expect(warning(read, "DANISHNAVWARN-LOCAL-262-2026")).toMatchObject({
      authority: "DANISH NAV WARN",
      identifier: "Local Warning-262-26",
      kind: "local"
    });
  });

  test("invariant 5: the text is the source's, with its link, issue time, area and hazard", async () => {
    const w = warning(await readWith(BODY), "DANISHNAVWARN-473-2026");
    expect(w).toMatchObject({
      text: {
        en:
          "Denmark. Kattegat. Sjaellands rev. Light buoy unlit.\n\n" +
          "The starboard hand light buoy No 15 in pos. 55° 57.4'N - 010° 59.5'E is unlit."
      },
      issued: "2026-12-06T19:03:24.000Z",
      area: "Denmark, Kattegat",
      locality: "Sjaellands rev",
      hazard: "Light buoy",
      hazardDetail: "Light buoy unlit",
      cancels: [],
      link: "https://niord.dma.dk/rest/public/v1/message/7c74eb1b-2cca-42e3-9e17-20160c6b3229?lang=en",
      geometry: [
        {
          provenance: "source",
          shape: { type: "Point", coordinates: [10.991811354241676, 55.95616503351715] }
        }
      ]
    });
    expect(w.validUntil).toBeUndefined();
  });

  test("HTML in the details is read as text: entities decoded, no markup left", async () => {
    const read = await readWith(BODY);
    const texts = read.warnings.map((w) => w.text.en ?? "");
    expect(texts.filter((t) => /<[a-z/]|&[#a-z0-9]+;/i.test(t))).toEqual([]);
    expect(texts.every((t) => t.trim() === t && !/\n{3}/.test(t))).toBe(true);
  });
});

describe("W3: a Danish warning in Niord and on the Sjöfartsverket page", () => {
  test("is one warning with two reports, located by Niord's own geometry", async () => {
    const page = fixture("sjofartsverket/2026-12-06/Navtex.html");
    const fromPage = await sjofartsverketNavtex.read(
      context(answering(page), Date.UTC(2026, 11, 6, 21, 36))
    );
    const fromNiord = await readWith(BODY);
    let state = applyRead(emptyState(), fromPage, SJOFARTSVERKET_NAVTEX);
    state = applyRead(state, fromNiord, NIORD);
    const warnings = projectAll(state, READ_AT);
    // 469/26 and 473/26 are on both.
    expect(warnings).toHaveLength(25 + 26 - 2);
    const both = warnings.filter((w) => w.reports.length > 1);
    expect(both.map((w) => [w.key, w.reports.map((r) => r.sourceId)])).toEqual([
      ["DANISHNAVWARN-469-2026", ["niord-dk", "sjofartsverket-navtex"]],
      ["DANISHNAVWARN-473-2026", ["niord-dk", "sjofartsverket-navtex"]]
    ]);
    expect(both.every((w) => w.geometry.every((g) => g.sourceId === "niord-dk"))).toBe(true);
    const merged = warnings.filter((w) => w.key === "DANISHNAVWARN-473-2026");
    expect(merged).toHaveLength(1);
    const w = merged[0];
    expect(w?.reports.map((r) => [r.sourceId, r.attribution])).toEqual([
      ["niord-dk", "Danish Emergency Management Agency (Beredskabsstyrelsen)"],
      ["sjofartsverket-navtex", "Swedish Maritime Administration (Sjöfartsverket)"]
    ]);
    expect(w?.state).toEqual({ status: "inForce" });
    expect(w?.geometry).toEqual([
      {
        provenance: "source",
        sourceId: "niord-dk",
        shape: { type: "Point", coordinates: [10.991811354241676, 55.95616503351715] }
      }
    ]);
    // The page's own text position is kept in its report and agrees with Niord's to 0.1'.
    const parsed = w?.reports[1]?.observation.geometry[0];
    expect(parsed?.provenance).toBe("parsed");
    const [lon, lat] = (
      parsed === undefined ? [0, 0] : shapePositions(parsed.shape)[0]
    ) as Position;
    expect(Math.abs(lon - 10.991811354241676) * 60).toBeLessThan(0.1);
    expect(Math.abs(lat - 55.95616503351715) * 60).toBeLessThan(0.1);
  });

  test("a complete Niord read without it leaves it in force while the page lists it", async () => {
    const page = fixture("sjofartsverket/2026-12-06/Navtex.html");
    let state = applyRead(
      emptyState(),
      await sjofartsverketNavtex.read(context(answering(page), Date.UTC(2026, 11, 6, 21, 36))),
      SJOFARTSVERKET_NAVTEX
    );
    state = applyRead(state, await readWith(BODY), NIORD);
    const later = await readWith(
      recorded().filter((m) => m.shortId !== "NW-473-26"),
      READ_AT + 60_000
    );
    expect(later.outcome).toBe("complete");
    state = applyRead(state, later, NIORD);
    const w = projectAll(state, READ_AT + 60_000).find((x) => x.key === "DANISHNAVWARN-473-2026");
    expect(w?.state).toEqual({ status: "inForce" });
    expect(w?.reports.map((r) => [r.sourceId, r.withdrawnAt])).toEqual([
      ["sjofartsverket-navtex", undefined],
      ["niord-dk", toIso(READ_AT + 60_000)]
    ]);
  });
});

describe("Niord adapter: incomplete reads (invariant 1)", () => {
  const all = recorded();
  const cases: [string, string | (() => Promise<Response>) | unknown[], string, string, number][] =
    [
      [
        "an HTTP error",
        async () => new Response("busy", { status: 503 }),
        "httpStatus",
        "HTTP 503 from Niord",
        0
      ],
      ["a truncated body", BODY.slice(0, 4000), "parse", "the Niord answer is not JSON", 0],
      [
        "an answer that is not a list",
        '{"error":"busy"}',
        "parse",
        "the Niord answer is not a list",
        0
      ],
      [
        "a network failure",
        () => Promise.reject(new TypeError("fetch failed")),
        "network",
        "Niord: fetch failed",
        0
      ],
      [
        "a message listed twice in place of another",
        all.map((m) => (m.shortId === "NW-473-26" ? message("NW-469-26") : m)),
        "completenessMarker",
        "a Niord message was listed twice",
        26
      ],
      [
        "two messages with one key",
        [...all, { ...message("NW-473-26"), id: "another" }],
        "completenessMarker",
        "two Niord messages have the key DANISHNAVWARN-473-2026",
        27
      ],
      [
        "a series this version does not read",
        [...all, { ...message("NW-473-26"), id: "nm", messageSeries: { seriesId: "dma-nm" } }],
        "unmappedItems",
        "1 Niord messages not understood, first: message nm is in the series dma-nm, which is not read",
        26
      ],
      [
        "a number field that disagrees with the identifier",
        all.map((m) => (m.shortId === "NW-473-26" ? { ...m, number: 474 } : m)),
        "unmappedItems",
        "1 Niord messages not understood, first: NW-473-26 disagrees with its number field",
        25
      ]
    ];

  test.each(cases)("%s", async (_name, body, kind, detail, kept) => {
    const read = await readWith(body);
    expect(read).toMatchObject({
      outcome: "incomplete",
      sourceId: "niord-dk",
      failure: { kind, detail }
    });
    expect(read.warnings).toHaveLength(kept);
  });

  test("a timeout is incomplete", async () => {
    const hanging = ((_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as typeof fetch;
    jest.useFakeTimers();
    try {
      const pending = niord.read(context(hanging, READ_AT));
      await jest.advanceTimersByTimeAsync(30_000);
      expect(await pending).toMatchObject({
        outcome: "incomplete",
        failure: { kind: "timeout", detail: "Niord did not answer in 30 s" }
      });
    } finally {
      jest.useRealTimers();
    }
  });

  test("after a complete read, every failed read keeps all 26 warnings in force", async () => {
    const first = await readWith(BODY);
    let state = applyRead(emptyState(), first, NIORD);
    const keys = first.warnings.map((w) => w.key);
    // After each failed read, the outcome and how many of the 26 are still in force:
    // checked read by read, so a later read cannot restore what an earlier one withdrew.
    const after: [string, number][] = [];
    for (const [i, [, body]] of cases.entries()) {
      const at = READ_AT + (i + 1) * 60_000;
      const failed = await readWith(body, at);
      state = applyRead(state, failed, NIORD);
      const inForce = projectAll(state, at).filter(
        (w) => keys.includes(w.key) && w.state.status === "inForce"
      );
      after.push([failed.outcome, inForce.length]);
    }
    expect(after).toEqual(Array(cases.length).fill(["incomplete", 26]));
  });

  test("a complete read that no longer lists a warning withdraws that one only", async () => {
    let state = applyRead(emptyState(), await readWith(BODY), NIORD);
    const later = await readWith(
      recorded().filter((m) => m.shortId !== "Local Warning-262-26"),
      READ_AT + 60_000
    );
    expect(later.outcome).toBe("complete");
    state = applyRead(state, later, NIORD);
    const ended = projectAll(state, READ_AT + 60_000).filter((w) => w.state.status !== "inForce");
    expect(ended.map((w) => [w.key, w.state])).toEqual([
      [
        "DANISHNAVWARN-LOCAL-262-2026",
        { status: "cancelled", reason: "withdrawn", at: toIso(READ_AT + 60_000) }
      ]
    ]);
  });
});

describe("Niord message mapping", () => {
  test("firing exercises are not read; other messages that are not warnings are not mapped", () => {
    const fe = recorded().find(
      (m) => (m.messageSeries as { seriesId: string }).seriesId === "dma-fe"
    );
    expect(mapMessage(fe, READ_AT)).toBeNull();
    const nw = message("NW-473-26");
    expect([
      mapMessage("text", READ_AT),
      mapMessage({ ...nw, status: "DRAFT" }, READ_AT),
      mapMessage({ ...nw, mainType: "NM" }, READ_AT),
      mapMessage({ ...nw, shortId: "NM-473-26" }, READ_AT),
      mapMessage({ ...nw, shortId: undefined }, READ_AT),
      mapMessage({ ...nw, messageSeries: undefined }, READ_AT),
      mapMessage({ ...nw, descs: [], parts: [] }, READ_AT)
    ]).toEqual([
      "a message is not an object",
      "message 7c74eb1b-2cca-42e3-9e17-20160c6b3229 is NW DRAFT, not a published warning",
      "message 7c74eb1b-2cca-42e3-9e17-20160c6b3229 is NM PUBLISHED, not a published warning",
      "message 7c74eb1b-2cca-42e3-9e17-20160c6b3229 has no identifier",
      "message 7c74eb1b-2cca-42e3-9e17-20160c6b3229 has no identifier",
      "message 7c74eb1b-2cca-42e3-9e17-20160c6b3229 is in the series undefined, which is not read",
      "NW-473-26 has no text"
    ]);
  });

  test("invariant 4: geometry with the axes swapped lies outside Danish waters and is not used", () => {
    const m = message("NW-473-26");
    const swapped = withGeometry(m, {
      type: "FeatureCollection",
      features: [{ type: "Feature", geometry: { type: "Point", coordinates: [55.956, 10.991] } }]
    });
    expect(mapped(swapped)).toMatchObject({
      key: "DANISHNAVWARN-473-2026",
      geometry: [],
      unlocatedReason: "the source's geometry lies outside its service area and was not used"
    });
  });

  test("invariant 4: a part without a feature list is not dropped beside a readable one", () => {
    const m = message("NW-473-26");
    for (const features of [null, "invalid", undefined, {}]) {
      const w = mapped({
        ...m,
        parts: [...m.parts, { type: "DETAILS", geometry: { type: "FeatureCollection", features } }]
      });
      expect([w.geometry, w.unlocatedReason]).toEqual([
        [],
        "the source's geometry could not be read"
      ]);
    }
  });

  test("a series named like an object property is not read, and does not throw", async () => {
    const nw = message("NW-473-26");
    for (const seriesId of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(mapMessage({ ...nw, messageSeries: { seriesId } }, READ_AT)).toBe(
        `message ${nw.id} is in the series ${seriesId}, which is not read`
      );
    }
    const read = await readWith([
      ...recorded(),
      { ...nw, id: "x", messageSeries: { seriesId: "constructor" } }
    ]);
    expect(read).toMatchObject({ outcome: "incomplete", failure: { kind: "unmappedItems" } });
    expect(read.warnings).toHaveLength(26);
  });

  test("a non-breaking space in the details is a space, so the position is read", () => {
    const m = message("NW-473-26");
    const details =
      "The buoy in pos. 55&deg;&nbsp;57.4'N&nbsp;-&nbsp;010&deg;&nbsp;59.5'E is unlit.";
    const w = mapped({
      ...m,
      parts: m.parts.map(({ geometry: _g, ...p }) => ({
        ...p,
        descs: [{ lang: "en", details }]
      }))
    });
    expect(w.text.en).toContain("55° 57.4'N - 010° 59.5'E");
    expect(w.geometry.map((g) => g.provenance)).toEqual(["parsed"]);
    expect(w.unlocatedReason).toBeUndefined();
  });

  test("invariant 4: a part whose geometry cannot be read leaves the warning unlocated", () => {
    const m = message("NW-473-26");
    for (const geometry of [
      { type: "GeometryCollection", geometries: [] },
      { type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "Curve" } }] },
      { type: "FeatureCollection", features: ["x"] },
      { type: "FeatureCollection", features: [] }
    ]) {
      expect(mapped(withGeometry(m, geometry))).toMatchObject({
        geometry: [],
        unlocatedReason: "the source's geometry could not be read"
      });
    }
  });

  test("without source geometry the text is read, and each shape names its span", () => {
    const m = message("NW-473-26");
    const w = mapped({ ...m, parts: m.parts.map(({ geometry: _g, ...p }) => p) });
    const text = w.text.en ?? "";
    expect(w.geometry.map((g) => g.provenance)).toEqual(["parsed"]);
    const g = w.geometry[0];
    if (g?.provenance !== "parsed") {
      throw new Error("not parsed");
    }
    expect(text.slice(g.span.start, g.span.end)).toBe("55° 57.4'N - 010° 59.5'E");
    const [lon, lat] = shapePositions(g.shape)[0] as Position;
    expect([lon, lat].map((v) => Math.round(v * 6000) / 100)).toEqual([659.5, 3357.4]);
  });

  test("a buffer around the source's shapes is stated, the shapes kept", () => {
    const m = message("NW-473-26");
    const geometry = (m.parts[0] as { geometry: { features: Record<string, unknown>[] } }).geometry;
    const buffered = withGeometry(m, {
      ...geometry,
      features: geometry.features.map((f) => ({
        ...f,
        properties: { bufferRadius: 500, bufferRadiusType: "m" }
      }))
    });
    expect(mapped(buffered)).toMatchObject({
      geometry: [{ provenance: "source" }],
      unlocatedReason: "the source gives a buffer around its geometry, which is not drawn"
    });
  });

  test("the end of publication is the warning's end; a visible subject is part of the text", () => {
    const m = message("NW-473-26");
    const w = mapped({
      ...m,
      publishDateTo: "2026-12-20T12:00:00.000+00:00",
      parts: m.parts.map((p) => ({ ...p, hideSubject: false }))
    });
    expect(w.validUntil).toBe("2026-12-20T12:00:00.000Z");
    expect(w.text.en).toBe(
      "Denmark. Kattegat. Sjaellands rev. Light buoy unlit.\n\nLight buoy unlit\n" +
        "The starboard hand light buoy No 15 in pos. 55° 57.4'N - 010° 59.5'E is unlit."
    );
  });

  test("no category, area or vicinity: those fields are left out, not guessed", () => {
    const m = message("NW-473-26");
    const w = mapped({ ...m, categories: [], areas: [], descs: [{ lang: "en", title: "T" }] });
    for (const field of ["hazard", "hazardDetail", "area", "locality"] as const) {
      expect(w[field]).toBeUndefined();
    }
  });
});
