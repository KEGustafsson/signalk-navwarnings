import { shapePositions, type Position } from "../../src/foundation/geometry";
import type { SourceRead, WarningObservation } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import type { SourceAdapter } from "../../src/sources/adapter";
import { ADAPTERS } from "../../src/sources/registry";
import {
  SJOFARTSVERKET_NAVTEX,
  SJOFARTSVERKET_VHF,
  sjofartsverketNavtex,
  sjofartsverketVhf
} from "../../src/sources/sjofartsverket";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { readPositions } from "../../src/text/position";
import { growth } from "../helpers/growth";
import { context, fixture } from "../helpers/make";

/** Against the pages read on 2026-12-06 21:36 UTC, recorded in fixtures/sjofartsverket/. */

const READ_AT = Date.UTC(2026, 11, 6, 21, 36);
const NAVTEX = fixture("sjofartsverket/2026-12-06/Navtex.html");
const VHF = fixture("sjofartsverket/2026-12-06/VHF.html");

function answering(body: string | (() => Promise<Response>), urls: string[] = []): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    urls.push(String(input));
    return typeof body === "string" ? new Response(body) : body();
  }) as typeof fetch;
}

async function readPage(
  adapter: SourceAdapter,
  body: string | (() => Promise<Response>),
  nowMs = READ_AT
): Promise<SourceRead> {
  return adapter.read(context(answering(body), nowMs));
}

function warning(read: SourceRead, key: string): WarningObservation {
  const found = read.warnings.find((w) => w.key === key);
  if (found === undefined) {
    throw new Error(`${key} not in the read`);
  }
  return found;
}

/** A page with the area list's count for `area` changed by `delta`. */
function recount(page: string, area: string, delta: number): string {
  return page.replace(
    new RegExp(`(${area} \\()(\\d+)\\)`),
    (_m, head: string, n: string) => `${head}${Number(n) + delta})`
  );
}

/** The page without the paragraph of `identifier` in its first area. */
function without(page: string, identifier: string): string {
  const at = page.indexOf(identifier);
  const start = page.lastIndexOf("<p>", at);
  const end = page.indexOf("</p>", at) + "</p>".length;
  return page.slice(0, start) + page.slice(end);
}

const same = (a: Position, b: Position): boolean => a[0] === b[0] && a[1] === b[1];

describe("Sjöfartsverket adapters on the recorded pages", () => {
  test("are registered, off by default like every source, with their pages and attribution", async () => {
    expect(ADAPTERS).toEqual(expect.arrayContaining([sjofartsverketNavtex, sjofartsverketVhf]));
    expect([SJOFARTSVERKET_NAVTEX, SJOFARTSVERKET_VHF].map((d) => [d.id, d.licence])).toEqual([
      ["sjofartsverket-navtex", "No licence stated"],
      ["sjofartsverket-vhf", "No licence stated"]
    ]);
    const urls: string[] = [];
    await sjofartsverketNavtex.read(context(answering(NAVTEX, urls), READ_AT));
    await sjofartsverketVhf.read(context(answering(VHF, urls), READ_AT));
    expect(urls).toEqual([
      "https://navvarn.sjofartsverket.se/en/Navigationsvarningar/Navtex",
      "https://navvarn.sjofartsverket.se/en/Navigationsvarningar/VHF"
    ]);
  });

  test("W2 exit criterion: complete reads; each warning located, or unlocated with its reason", async () => {
    const navtex = await readPage(sjofartsverketNavtex, NAVTEX);
    const vhf = await readPage(sjofartsverketVhf, VHF);
    expect([navtex.outcome, navtex.at, navtex.warnings.length]).toEqual([
      "complete",
      toIso(READ_AT),
      25
    ]);
    expect([vhf.outcome, vhf.warnings.length]).toEqual(["complete", 12]);
    const all = [...navtex.warnings, ...vhf.warnings];
    expect(all.filter((w) => w.geometry.length === 0 && w.unlocatedReason === undefined)).toEqual(
      []
    );
    expect(
      all.filter((w) => w.geometry.length === 0).map((w) => [w.key, w.unlocatedReason])
    ).toEqual([
      ["BALTICSEANAVWARN-30-2026", "the text gives no position"],
      ["BALTICSEANAVWARN-30-2026", "the text gives no position"]
    ]);
    // No positions were half read or out of the service area on these pages; the one located
    // warning with a reason names the distance to keep clear that its point does not show.
    expect(
      all
        .filter((w) => w.geometry.length > 0 && w.unlocatedReason !== undefined)
        .map((w) => [w.key, w.unlocatedReason])
    ).toEqual([
      [
        "GERMANNAVWARN-606-2026",
        'the shapes do not show all the text states: "SAFETY DISTANCE OF 0,5 NM" is a distance to keep clear, which is not drawn'
      ]
    ]);
  });

  test("W2 exit criterion: no position without the span of text it was read from", async () => {
    const all = [
      ...(await readPage(sjofartsverketNavtex, NAVTEX)).warnings,
      ...(await readPage(sjofartsverketVhf, VHF)).warnings
    ];
    const mismatched: string[] = [];
    let shapes = 0;
    for (const w of all) {
      for (const g of w.geometry) {
        shapes += 1;
        if (g.provenance !== "parsed") {
          mismatched.push(`${w.key}: not parsed`);
          continue;
        }
        const spanText = (w.text[g.span.lang] ?? "").slice(g.span.start, g.span.end);
        const read = readPositions(spanText).positions.map((p) => p.position);
        const positions = shapePositions(g.shape);
        const circle = g.shape.type === "Polygon" && positions.length === 37 && read.length === 1;
        const corners =
          g.shape.type === "Polygon" ? positions.slice(0, positions.length - 1) : positions;
        const agrees =
          circle ||
          (read.length === corners.length &&
            read.every((p, i) => same(p, corners[i] ?? [NaN, NaN])));
        if (!agrees) {
          mismatched.push(`${w.key}: ${JSON.stringify(spanText)}`);
        }
      }
    }
    expect(mismatched).toEqual([]);
    expect(shapes).toBe(36);
  });

  test("shapes as the texts give them", async () => {
    const read = await readPage(sjofartsverketNavtex, NAVTEX);
    const kinds = (key: string): string[] => warning(read, key).geometry.map((g) => g.shape.type);
    expect(kinds("POLISHNAVWARN-337-2026")).toEqual(["Polygon"]);
    expect(kinds("KALININGRADNAVWARN-282-2026")).toEqual(["Polygon"]);
    expect(kinds("LITHUANIANNAVWARN-75-2026")).toEqual(["Polygon"]);
    expect(kinds("ESTONIANNAVWARN-188-2026")).toEqual(["Polygon"]);
    expect(kinds("LATVIANNAVWARN-29-2026")).toEqual(["Polygon"]);
    expect(kinds("LITHUANIANNAVWARN-92-2026")).toEqual(["Point", "Point"]);
    expect(kinds("DANISHNAVWARN-469-2026")).toEqual(["Point"]);
    // The two-digit longitude of §2.6 and the decimal comma.
    expect(shapePositions(warning(read, "LITHUANIANNAVWARN-92-2026").geometry[1]!.shape)).toEqual([
      [21 + 5.95 / 60, 55 + 43.5 / 60]
    ]);
    expect(shapePositions(warning(read, "GERMANNAVWARN-580-2026").geometry[0]!.shape)).toEqual([
      [11 + 18.5 / 60, 54 + 31.5 / 60]
    ]);
  });

  test("invariant 5: identifier, text and link are the page's own", async () => {
    const read = await readPage(sjofartsverketNavtex, NAVTEX);
    const danish = warning(read, "DANISHNAVWARN-469-2026");
    expect(danish).toMatchObject({
      authority: "DANISH NAV WARN",
      identifier: "DANISH NAV WARN 469/26",
      kind: "coastal",
      issued: "2026-12-03T19:15:00.000Z",
      area: "The Belts",
      link: "https://navvarn.sjofartsverket.se/en/Navigationsvarningar/Navtex#display-area-4",
      text: {
        en: 'DENMARK. GREAT BELT. LANGELAND BELT.\nSAFE WATER LIGHT BUOY "4" 54-59.5N\n011-01.3E OFF STATION.'
      }
    });
    expect(warning(read, "LITHUANIANNAVWARN-92-2026").text.en).toContain(
      "ON THE “ĮPLAUKOS PIRMINIS” (0008.1, C3335) ISO.R.3S,"
    );
  });

  test("one warning written two ways is one warning, filed under the areas of both", async () => {
    // The second of the eight listings of 030/26 written without its leading zero.
    let seen = 0;
    const page = NAVTEX.replace(/BALTIC SEA NAV WARN(\s+)030\/26/g, (whole, gap: string) =>
      ++seen === 2 ? `BALTIC SEA NAV WARN${gap}30/26` : whole
    );
    const [read, recorded] = [
      await readPage(sjofartsverketNavtex, page),
      await readPage(sjofartsverketNavtex, NAVTEX)
    ];
    expect([read.outcome, read.warnings.length]).toEqual(["complete", 25]);
    expect(warning(read, "BALTICSEANAVWARN-30-2026").area).toBe(
      warning(recorded, "BALTICSEANAVWARN-30-2026").area
    );
  });

  test("a copy that cannot be read does not hide a copy of the same warning that can", async () => {
    // The first listing of 030/26 without its text, the second written as 30/26.
    let seen = 0;
    const page = NAVTEX.replace(
      /(BALTIC SEA NAV WARN\s+)030\/26(\s*<\/b>\s*<span style="white-space: pre-line">)([^<]*)/g,
      (whole, name: string, between: string, text: string) => {
        seen += 1;
        if (seen === 1) {
          return `${name}030/26${between}`;
        }
        return seen === 2 ? `${name}30/26${between}${text}` : whole;
      }
    );
    const read = await readPage(sjofartsverketNavtex, page);
    expect(read.outcome).toBe("incomplete");
    expect(read.outcome === "incomplete" && read.failure.detail).toContain("030/26 has no text");
    expect(warning(read, "BALTICSEANAVWARN-30-2026").text.en).toContain("GULF OF FINLAND");
    expect(read.warnings).toHaveLength(25);
  });

  test("a warning under several areas is one warning filed under all of them", async () => {
    const read = await readPage(sjofartsverketNavtex, NAVTEX);
    const baltic = warning(read, "BALTICSEANAVWARN-30-2026");
    expect(read.warnings.filter((w) => w.key === baltic.key)).toHaveLength(1);
    expect([baltic.kind, baltic.area]).toEqual([
      "subarea",
      "Western Baltic, Southern Baltic, South-eastern Baltic, Central Baltic, Northern Baltic, " +
        "Gulf of Riga, Gulf of Finland, Sea of Åland and Archipelago Sea"
    ]);
  });

  test("end times and cancellations from the text", async () => {
    const read = await readPage(sjofartsverketNavtex, NAVTEX);
    const ends = Object.fromEntries(
      read.warnings.filter((w) => w.validUntil !== undefined).map((w) => [w.key, w.validUntil])
    );
    expect(ends).toMatchObject({
      "POLISHNAVWARN-337-2026": "2026-12-09T11:00:00.000Z",
      "POLISHNAVWARN-332-2026": "2026-12-12T13:00:00.000Z",
      "LITHUANIANNAVWARN-94-2026": "2026-12-09T15:00:00.000Z",
      "LATVIANNAVWARN-29-2026": "2026-12-08T13:00:00.000Z",
      "ESTONIANNAVWARN-195-2026": "2026-12-07T13:00:00.000Z",
      "KALININGRADNAVWARN-283-2026": "2026-12-31T22:00:00.000Z"
    });
    expect(Object.keys(ends)).toHaveLength(14);
    expect(
      read.warnings.filter((w) => w.cancels.length > 0).map((w) => [w.key, w.cancels])
    ).toEqual([
      ["GERMANNAVWARN-580-2026", ["GERMANNAVWARN-516-2026"]],
      ["LITHUANIANNAVWARN-92-2026", ["LITHUANIANNAVWARN-T-74-2026"]]
    ]);
  });
});

describe("Sjöfartsverket adapters: incomplete reads (invariant 1)", () => {
  const cases: [string, string | (() => Promise<Response>), string, string, number][] = [
    [
      "an HTTP error",
      () => Promise.resolve(new Response("busy", { status: 503 })),
      "httpStatus",
      "HTTP 503 from the NAVTEX page",
      0
    ],
    [
      "a network failure",
      () => Promise.reject(new TypeError("fetch failed")),
      "network",
      "the NAVTEX page: fetch failed",
      0
    ],
    [
      "a truncated body",
      NAVTEX.slice(0, NAVTEX.indexOf('<div id="display-area-9"') + 40),
      "completenessMarker",
      "the NAVTEX page: the area Lake Mälaren and Södertälje Canal was not found",
      16
    ],
    [
      "no Latest Update stamp",
      NAVTEX.replace("Latest Update of Navigational Warnings", "Updated"),
      "completenessMarker",
      "the NAVTEX page: the page has no Latest Update stamp that reads as a time",
      25
    ],
    [
      "a Latest Update stamp with more figures after its minutes",
      NAVTEX.replace("2026-12-06 20:18", "2026-12-06 20:180"),
      "completenessMarker",
      "the NAVTEX page: the page has no Latest Update stamp that reads as a time",
      25
    ],
    [
      "a Latest Update stamp with letters after its minutes",
      NAVTEX.replace("2026-12-06 20:18", "2026-12-06 20:18xyz"),
      "completenessMarker",
      "the NAVTEX page: the page has no Latest Update stamp that reads as a time",
      25
    ],
    [
      "a Latest Update stamp whose seconds are no time",
      NAVTEX.replace("2026-12-06 20:18", "2026-12-06 20:18:99"),
      "completenessMarker",
      "the NAVTEX page: the page has no Latest Update stamp that reads as a time",
      25
    ],
    [
      "a Latest Update stamp that is no date",
      NAVTEX.replace("2026-12-06 20:18", "2026-02-30 20:18"),
      "completenessMarker",
      "the NAVTEX page: the page has no Latest Update stamp that reads as a time",
      25
    ],
    [
      "no area list",
      NAVTEX.replace(/<a id="cb-/g, '<a id="area-'),
      "completenessMarker",
      "the NAVTEX page: the page has no area list",
      25
    ],
    [
      "an area list entry that links to another area",
      NAVTEX.replace(
        '<a id="cb-3-link" href="#display-area-3">',
        '<a id="cb-3-link" href="#display-area-4">'
      ),
      "completenessMarker",
      "the NAVTEX page: the area list could not be read",
      25
    ],
    [
      "an area that is not in the area list",
      NAVTEX.replace(
        '<div id="display-area-0"',
        '<div id="display-area-99" class="x"><h5>Bottenviken</h5></div><div id="display-area-0"'
      ),
      "completenessMarker",
      "the NAVTEX page: the area Bottenviken is not in the area list",
      25
    ],
    [
      "a renamed area heading",
      NAVTEX.replace("<h5>The Belts</h5>", "<h5>Belts</h5>"),
      "completenessMarker",
      "the NAVTEX page: the area The Belts was not found",
      25
    ],
    [
      "a warning missing from its area",
      without(NAVTEX, "469/26"),
      "completenessMarker",
      "the NAVTEX page: The Belts lists 1 warnings and 0 were read",
      24
    ],
    [
      "a changed layout: warning paragraphs in another form",
      NAVTEX.replace(/white-space: pre-line/g, "white-space: pre-wrap"),
      "completenessMarker",
      "the NAVTEX page: Kattegat lists 1 warnings and 0 were read",
      0
    ],
    [
      "a paragraph that is not a warning",
      NAVTEX.replace("<h5>Skagerrak</h5>", "<h5>Skagerrak</h5><p>Warnings resume at 06 UTC</p>"),
      "unmappedItems",
      'the NAVTEX page: 1 items not understood, first: "Warnings resume at 06 UTC" in Skagerrak',
      25
    ],
    [
      "a paragraph with attributes in an area listed as empty",
      NAVTEX.replace(
        "<h5>Skagerrak</h5>",
        '<h5>Skagerrak</h5><p class="alert">Warning data temporarily unavailable</p>'
      ),
      "unmappedItems",
      'the NAVTEX page: 1 items not understood, first: "Warning data temporarily unavailable" in Skagerrak',
      25
    ],
    [
      "text outside any paragraph",
      NAVTEX.replace("<h5>Skagerrak</h5>", "<h5>Skagerrak</h5><span>Data unavailable</span>"),
      "unmappedItems",
      'the NAVTEX page: 1 items not understood, first: "Data unavailable" in Skagerrak',
      25
    ],
    [
      "an identifier that cannot be read",
      NAVTEX.replace(/DANISH NAV WARN\s+469\/26/, "DANISH NAVWARN 469-26"),
      "unmappedItems",
      'the NAVTEX page: 1 items not understood, first: "DANISH NAVWARN 469-26" is not a warning identifier',
      24
    ]
  ];

  test.each(cases)("%s", async (_name, body, kind, detail, kept) => {
    const read = await readPage(sjofartsverketNavtex, body);
    expect(read).toMatchObject({ outcome: "incomplete", failure: { kind, detail } });
    expect(read.warnings).toHaveLength(kept);
  });

  test.each([
    [sjofartsverketNavtex, NAVTEX, "the NAVTEX page did not answer in 30 s", 25],
    [sjofartsverketVhf, VHF, "the VHF page did not answer in 30 s", 12]
  ] as const)(
    "a timeout of %#: incomplete, and every warning stays",
    async (adapter, page, detail, count) => {
      const state = applyRead(emptyState(), await readPage(adapter, page), adapter.descriptor);
      // A page that never answers: the read gives up when the bounded fetch aborts it.
      const hanging = ((_input: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        })) as typeof fetch;
      jest.useFakeTimers();
      try {
        const pending = adapter.read(context(hanging, READ_AT + 60_000));
        await jest.advanceTimersByTimeAsync(30_000);
        const read = await pending;
        expect(read).toMatchObject({
          outcome: "incomplete",
          sourceId: adapter.descriptor.id,
          failure: { kind: "timeout", detail }
        });
        const after = applyRead(state, read, adapter.descriptor);
        expect(projectAll(after, READ_AT + 60_000).map((w) => w.state.status)).toEqual(
          Array(count).fill("inForce")
        );
      } finally {
        jest.useRealTimers();
      }
    }
  );

  test("the VHF adapter names its own page", async () => {
    const read = await readPage(sjofartsverketVhf, VHF.replace("Latest Update", "Last update"));
    expect(read).toMatchObject({
      outcome: "incomplete",
      sourceId: "sjofartsverket-vhf",
      failure: { detail: "the VHF page: the page has no Latest Update stamp that reads as a time" }
    });
  });

  test("after a complete read, every kind of failed read keeps all 25 warnings in force", async () => {
    let state = applyRead(
      emptyState(),
      await readPage(sjofartsverketNavtex, NAVTEX),
      SJOFARTSVERKET_NAVTEX
    );
    const outcomes: string[] = [];
    for (const [, body] of cases) {
      const failed = await readPage(sjofartsverketNavtex, body, READ_AT + 60_000);
      outcomes.push(failed.outcome);
      state = applyRead(state, failed, SJOFARTSVERKET_NAVTEX);
    }
    expect(outcomes).toEqual(Array(cases.length).fill("incomplete"));
    expect(projectAll(state, READ_AT + 60_000).map((w) => w.state.status)).toEqual(
      Array(25).fill("inForce")
    );
  });

  test("a firing in January under a number of December is in force while the page lists it", async () => {
    // The page of 2026-12-12 with POLISH NAV WARN 338/26 dated at the start of a January firing,
    // as 342/26 carried `210700 UTC DEC` on 2026-12-22. It read as ended on 6 January 2026.
    const group = /\d{6} UTC DEC(\s*<br\s*\/?>\s*<b>\s*POLISH NAV WARN\s*338\/26)/g;
    const recorded = fixture("sjofartsverket/2026-12-12/Navtex.html");
    expect(recorded.match(group)).toHaveLength(1);
    const page = recorded
      .replace(group, "040700 UTC JAN$1")
      .replace("CANCEL THIS MSG 181700 UTC DEC", "CANCEL THIS MSG 061500 UTC JAN");
    for (const day of ["2026-12-30", "2027-01-04"]) {
      const now = Date.parse(`${day}T08:00:00Z`);
      const read = await readPage(
        sjofartsverketNavtex,
        page.replace("2026-12-12 07:07", `${day} 07:07`),
        now
      );
      const state = applyRead(emptyState(), read, SJOFARTSVERKET_NAVTEX);
      const w = projectAll(state, now).find((x) => x.key === "POLISHNAVWARN-338-2026");
      expect([read.outcome, w?.validUntil, w?.state.status]).toEqual([
        "complete",
        "2027-01-06T15:00:00.000Z",
        "inForce"
      ]);
    }
  });

  test("a complete page that no longer lists a warning withdraws that one only", async () => {
    let state = applyRead(
      emptyState(),
      await readPage(sjofartsverketNavtex, NAVTEX),
      SJOFARTSVERKET_NAVTEX
    );
    const later = await readPage(
      sjofartsverketNavtex,
      recount(without(NAVTEX, "469/26"), "The Belts", -1),
      READ_AT + 60_000
    );
    expect(later.outcome).toBe("complete");
    state = applyRead(state, later, SJOFARTSVERKET_NAVTEX);
    const states = projectAll(state, READ_AT + 60_000).map((w) => [w.key, w.state.status]);
    expect(states.filter(([, s]) => s !== "inForce")).toEqual([
      ["DANISHNAVWARN-469-2026", "cancelled"]
    ]);
  });
});

describe("Sjöfartsverket NAVTEX page of 2026-12-12: a heading without its year", () => {
  /** Read on 2026-12-12 08:39 UTC; Kattegat lists `DANISH NAV WARN 482` with `482/26` in its text. */
  const PAGE = fixture("sjofartsverket/2026-12-12/Navtex.html");
  const AT = Date.UTC(2026, 11, 12, 8, 39);
  const HEADING = /(<b>\s*DANISH NAV WARN\s+)482(\s*<\/b>)/;

  test("takes the identifier its text opens with, and the read is complete", async () => {
    const read = await readPage(sjofartsverketNavtex, PAGE, AT);
    expect([read.outcome, read.warnings.length]).toEqual(["complete", 27]);
    const w = warning(read, "DANISHNAVWARN-482-2026");
    expect([w.identifier, w.issued, w.area, w.geometry[0]?.provenance]).toEqual([
      "DANISH NAV WARN 482/26",
      "2026-12-11T16:20:00.000Z",
      "Kattegat",
      "parsed"
    ]);
    expect(w.text.en).toBe(
      "DANISH NAV WARN 482/26\nDENMARK. KATTEGAT. SJÆLLANDS REV.\n" +
        "SECTOR LIGHT SJÆLLANDS REV N 56-06.1N 011-12.1E UNLIT."
    );
  });

  test.each([
    ["another number", "483"],
    ["another authority", "GERMAN NAV WARN 482"],
    ["another series", "482(T)"]
  ])(
    "a heading that names %s than its text's identifier is not read, and the read is incomplete",
    async (_name, heading) => {
      const page = PAGE.replace(HEADING, (_m, head: string, tail: string) =>
        heading.includes("NAV WARN") ? `<b>${heading}${tail}` : `${head}${heading}${tail}`
      );
      expect(page).not.toBe(PAGE);
      const read = await readPage(sjofartsverketNavtex, page, AT);
      expect(read.outcome === "incomplete" && read.failure).toEqual({
        kind: "unmappedItems",
        detail: `the NAVTEX page: 1 items not understood, first: "${heading.includes("NAV WARN") ? heading : `DANISH NAV WARN ${heading}`}" is not a warning identifier`
      });
      expect(read.warnings).toHaveLength(26);
    }
  );

  test("a heading without its year over a text that names no warning is not read", async () => {
    const page = PAGE.replace("DANISH NAV WARN 482/26&#xD;&#xA;", "");
    expect(page).not.toBe(PAGE);
    const read = await readPage(sjofartsverketNavtex, page, AT);
    expect(read.outcome === "incomplete" && read.failure.detail).toBe(
      'the NAVTEX page: 1 items not understood, first: "DANISH NAV WARN 482" is not a warning identifier'
    );
    expect(read.warnings.map((w) => w.key)).not.toContain("DANISHNAVWARN-482-2026");
  });

  test("an identifier in the text does not replace a heading that has its year", async () => {
    const page = PAGE.replace(
      "DANISH NAV WARN 482/26&#xD;&#xA;",
      "DANISH NAV WARN 483/26&#xD;&#xA;"
    ).replace(HEADING, "$1482/26$2");
    const read = await readPage(sjofartsverketNavtex, page, AT);
    expect(read.outcome).toBe("complete");
    expect(warning(read, "DANISHNAVWARN-482-2026").identifier).toBe("DANISH NAV WARN 482/26");
    expect(read.warnings.map((w) => w.key)).not.toContain("DANISHNAVWARN-483-2026");
  });
});

test("a paragraph of markup that never closes is quoted in time linear in its length", async () => {
  // `html.replace(/<[^>]*>/g, " ")` took 32 s on 100 000 `<` (the review of 2026-12-19), and
  // the whole server waits for it. Four times the `<` take about four times as long now.
  const pages = new Map(
    [4_000, 16_000].map((n) => [
      n,
      NAVTEX.replace("<h5>Skagerrak</h5>", `<h5>Skagerrak</h5><p>${"<".repeat(n)}</p>`)
    ])
  );
  const read = await readPage(sjofartsverketNavtex, pages.get(16_000) ?? "");
  expect(read).toMatchObject({ outcome: "incomplete", failure: { kind: "unmappedItems" } });
  const g = await growth(
    async (n) => readPage(sjofartsverketNavtex, pages.get(n) ?? ""),
    4_000,
    16_000
  );
  expect(g).toBeLessThan(8);
});
