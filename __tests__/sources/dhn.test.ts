import fc from "fast-check";
import { shapePositions } from "../../src/foundation/geometry";
import type { SourceRead, WarningObservation } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import {
  bulletinDateMs,
  DHN_NAVAREA_XVI,
  DHN_PAGE,
  dhnNavareaXvi,
  headingYear
} from "../../src/sources/dhn";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { growth } from "../helpers/growth";
import { context, fixture } from "../helpers/make";

/** Against the page read on 2026-12-12 11:07 UTC, recorded in fixtures/dhn-navarea-xvi/. */

const READ_AT = Date.UTC(2026, 11, 12, 11, 7, 57);
const PAGE = fixture("dhn-navarea-xvi/2026-12-12/radioavisos-warnings.html");
/** Bulletin 691-2026, the newest on the page, is the first entry. */
const NEWEST = PAGE.indexOf('<div class="accordion-header">');
const SECOND = PAGE.indexOf('<div class="accordion-header">', NEWEST + 1);

function answering(body: string | (() => Promise<Response>), urls: string[] = []): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    urls.push(String(input));
    return typeof body === "string" ? new Response(body) : body();
  }) as typeof fetch;
}

async function readPage(
  body: string | (() => Promise<Response>),
  nowMs = READ_AT
): Promise<SourceRead> {
  return dhnNavareaXvi.read(context(answering(body), nowMs));
}

function warning(read: SourceRead, key: string): WarningObservation {
  const found = read.warnings.find((w) => w.key === key);
  if (found === undefined) {
    throw new Error(`${key} not in the read`);
  }
  return found;
}

/**
 * The newest bulletin edited, the rest of the page as recorded. Each edit sees the text the
 * ones before it left, so a line can be taken out and put back elsewhere. An edit that finds
 * nothing throws: a case would otherwise run on the page unchanged and prove nothing.
 */
function inNewestEach(edits: readonly (readonly [string, string])[]): string {
  let entry = PAGE.slice(NEWEST, SECOND);
  for (const [from, to] of edits) {
    if (!entry.includes(from)) {
      throw new Error(`${from} is not in the newest bulletin`);
    }
    entry = entry.replace(from, to);
  }
  return PAGE.slice(0, NEWEST) + entry + PAGE.slice(SECOND);
}

function inNewest(from: string, to: string): string {
  return inNewestEach([[from, to]]);
}

/** The page without its newest bulletin: 690-2026 of 11 December 1700 UTC is then the newest. */
const WITHOUT_NEWEST = PAGE.slice(0, NEWEST) + PAGE.slice(SECOND);

/** The newest bulletin's message with `body` as its warnings, in the page's form. */
function withWarnings(serie: string, body: readonly string[]): string {
  const entry = PAGE.slice(NEWEST, SECOND);
  const start = entry.indexOf("SERIE:");
  const end = entry.indexOf("NNNN<br />");
  const message = [`SERIE:${serie}`, "", ...body, "", ""].join("<br />\r\n");
  return (
    PAGE.slice(0, NEWEST) + entry.slice(0, start) + message + entry.slice(end) + PAGE.slice(SECOND)
  );
}

describe("DHN Peru NAVAREA XVI on the recorded page", () => {
  test("reads its page, with attribution and terms not stated", async () => {
    expect([DHN_NAVAREA_XVI.id, DHN_NAVAREA_XVI.attribution, DHN_NAVAREA_XVI.licence]).toEqual([
      "dhn-navarea-xvi",
      "Dirección de Hidrografía y Navegación (DIHIDRONAV), Marina de Guerra del Perú",
      "terms not stated by the service"
    ]);
    const urls: string[] = [];
    await dhnNavareaXvi.read(context(answering(PAGE, urls), READ_AT));
    expect(urls).toEqual(["https://www.dhn.mil.pe/portal/navarea/radioavisos-warnings"]);
  });

  test("the newest bulletin, 691-2026, is a complete read of the one warning it names in force", async () => {
    const read = await readPage(PAGE);
    expect([read.outcome, read.at, read.warnings.length]).toEqual(["complete", toIso(READ_AT), 1]);
    const w = warning(read, "NAVAREAXVI-110-2026");
    expect([w.authority, w.identifier, w.kind, w.area, w.locality, w.link]).toEqual([
      "NAVAREA XVI",
      "NAVAREA XVI 110/26",
      "navarea",
      "NAVAREA XVI",
      "PERU, CALLAO PORT",
      DHN_PAGE
    ]);
    expect(w.text).toEqual({
      en:
        "NAVAREA XVI 110/26\nPERU\nCALLAO PORT\nHIDRONAV-2235 HIDRONAV-2236\n" +
        "BUOY SPECIAL A1 ENTRANCE CHANNEL TO THE CALLAO PORT LIGHT SIGNAL AND TOPMARKS MISSING\n" +
        "12-02-55.0S 077-09-37.5W"
    });
    // The bulletin gives no issue time, and the text no end.
    expect([w.issued, w.validUntil, w.cancels]).toEqual([undefined, undefined, []]);
  });

  test("a position in degrees, minutes and seconds is read, with its span", async () => {
    const read = await readPage(PAGE);
    const w = warning(read, "NAVAREAXVI-110-2026");
    const g = w.geometry[0];
    expect([
      w.geometry.length,
      w.unlocatedReason,
      g?.shape,
      g?.provenance === "parsed" ? (w.text.en ?? "").slice(g.span.start, g.span.end) : undefined
    ]).toEqual([
      1,
      undefined,
      { type: "Point", coordinates: [-(77 + 9 / 60 + 37.5 / 3600), -(12 + 2 / 60 + 55 / 3600)] },
      "12-02-55.0S 077-09-37.5W"
    ]);
  });

  test("bulletin 690-2026 of the day before: two warnings, a gunnery area in seconds, its DIC end read", async () => {
    const read = await readPage(WITHOUT_NEWEST, Date.UTC(2026, 11, 11, 18));
    expect([read.outcome, read.warnings.map((w) => w.key)]).toEqual([
      "complete",
      ["NAVAREAXVI-108-2026", "NAVAREAXVI-110-2026"]
    ]);
    const gunnery = warning(read, "NAVAREAXVI-108-2026");
    expect([
      gunnery.locality,
      gunnery.geometry.map((g) => g.shape.type),
      gunnery.unlocatedReason
    ]).toEqual(["PERU, WEST PUNTA SALINAS", ["Polygon"], undefined]);
    // `CANCEL THIS MESSAGE 120100 UTC DIC 26`: the Spanish month is read.
    expect(gunnery.text.en?.endsWith("CANCEL THIS MESSAGE 120100 UTC DIC 26")).toBe(true);
    expect(gunnery.validUntil).toBe("2026-12-12T01:00:00.000Z");
  });

  test("a southern and western position in degrees and decimal minutes reads south and west", async () => {
    const body = withWarnings("110", [
      "NAVAREA XVI 110/26",
      "PERU",
      "CALLAO PORT",
      "HIDRONAV-2235",
      "BUOY MISSING",
      "12-02.9S 077-09.6W"
    ]);
    const read = await readPage(body);
    expect(read.outcome).toBe("complete");
    const w = warning(read, "NAVAREAXVI-110-2026");
    expect([w.unlocatedReason, w.geometry.map((g) => shapePositions(g.shape))]).toEqual([
      undefined,
      [[[-(77 + 9.6 / 60), -(12 + 2.9 / 60)]]]
    ]);
  });

  test("a position in decimal minutes next to one in seconds: both are read", async () => {
    const body = withWarnings("110", [
      "NAVAREA XVI 110/26",
      "PERU",
      "HIDRONAV-2235",
      "BUOYS MISSING",
      "12-02.9S 077-09.6W",
      "12-02-55.0S 077-09-37.5W"
    ]);
    const w = warning(await readPage(body), "NAVAREAXVI-110-2026");
    expect([w.geometry.map((g) => shapePositions(g.shape)), w.unlocatedReason]).toEqual([
      [
        [[-(77 + 9.6 / 60), -(12 + 2.9 / 60)]],
        [[-(77 + 9 / 60 + 37.5 / 3600), -(12 + 2 / 60 + 55 / 3600)]]
      ],
      undefined
    ]);
  });
});

describe("DHN Peru NAVAREA XVI on the page of 2026-12-22, whose SERIE is parted by a hyphen", () => {
  const LATER = fixture("dhn-navarea-xvi/2026-12-22/radioavisos-warnings.html");
  const AT = Date.UTC(2026, 11, 22, 21, 29);
  const outcomeOf = (read: SourceRead): [string, string, string[]] => [
    read.outcome,
    read.outcome === "incomplete" ? read.failure.detail : "",
    read.warnings.map((w) => w.key)
  ];

  test("`SERIE:110-113` names 110 and 113: a complete read of the two warnings it gives", async () => {
    const read = await readPage(LATER, AT);
    expect(outcomeOf(read)).toEqual([
      "complete",
      "",
      ["NAVAREAXVI-110-2026", "NAVAREAXVI-113-2026"]
    ]);
    const debris = warning(read, "NAVAREAXVI-113-2026");
    expect([debris.validUntil, debris.geometry.map((g) => g.shape.type)]).toEqual([
      "2027-01-22T14:49:00.000Z",
      ["Polygon"]
    ]);
  });

  test("a warning whose heading does not read gives the one before it no area, end or cancellation", async () => {
    // 113/26 under 110/26: before, 110/26 had the debris area and ended on 22 January.
    const [whole, ...merged] = await Promise.all(
      [
        LATER,
        LATER.replace("NAVAREA XVI 113/26<br />", ""),
        LATER.replace("NAVAREA XVI 113/26<br />", "NAVAREA XVI 113 26<br />")
      ].map((page) => readPage(page, AT))
    );
    const buoy = warning(whole!, "NAVAREAXVI-110-2026");
    for (const read of merged) {
      const w = warning(read, "NAVAREAXVI-110-2026");
      expect([read.outcome, w.geometry, w.validUntil, w.cancels, w.unlocatedReason]).toEqual([
        "incomplete",
        [],
        undefined,
        [],
        expect.stringContaining("may be another warning's")
      ]);
      expect(w.text.en).toContain("SPACE DEBRIS");
      // The store keeps the buoy where the read before put it.
      const d = DHN_NAVAREA_XVI;
      const state = applyRead(applyRead(emptyState(), whole!, d), read, d);
      const held = projectAll(state, Date.UTC(2027, 0, 23)).find((x) => x.key === w.key);
      expect([held?.state.status, held?.text, held?.geometry.map((g) => g.shape)]).toEqual([
        "inForce",
        buoy.text,
        buoy.geometry.map((g) => g.shape)
      ]);
    }
  });

  test("a bulletin whose SERIE does not read keeps each warning's own position, and takes no end", async () => {
    const read = await readPage(LATER.replace("SERIE:110-113", "SERIE:110+113"), AT);
    expect(read.warnings.map((w) => [w.key, w.geometry.length, w.validUntil])).toEqual([
      ["NAVAREAXVI-110-2026", 1, undefined],
      ["NAVAREAXVI-113-2026", 1, undefined]
    ]);
  });

  test("a hyphen between numbers the bulletin does not match is incomplete and keeps the warnings", async () => {
    const edits: readonly (readonly [string, string])[] = [
      ["NAVAREA XVI 113/26<br />", ""],
      [
        "NAVAREA XVI 113/26<br />",
        "NAVAREA XVI 111/26<br />\r\nA<br />\r\nNAVAREA XVI 113/26<br />"
      ],
      ["SERIE:110-113", "SERIE:108-110 113"]
    ];
    const reads = await Promise.all(
      edits.map(([from, to]) => readPage(LATER.replace(from, to), AT))
    );
    expect(reads.map(outcomeOf)).toEqual([
      [
        "incomplete",
        "the DHN NAVAREA XVI page: the newest bulletin names 110 113 in force and gives 110",
        ["NAVAREAXVI-110-2026"]
      ],
      [
        "incomplete",
        "the DHN NAVAREA XVI page: the newest bulletin names 110 113 in force and gives 110 111 113",
        ["NAVAREAXVI-110-2026", "NAVAREAXVI-111-2026", "NAVAREAXVI-113-2026"]
      ],
      [
        "incomplete",
        "the DHN NAVAREA XVI page: the newest bulletin names 108 110 113 in force and gives 110 113",
        ["NAVAREAXVI-110-2026", "NAVAREAXVI-113-2026"]
      ]
    ]);
  });
});

describe("DHN Peru NAVAREA XVI at the new year", () => {
  /** The newest bulletin of 2026-12-22 as the first of 2027, then edited. */
  function firstOf2027(edits: readonly (readonly [string, string])[] = []): string {
    let page = fixture("dhn-navarea-xvi/2026-12-22/radioavisos-warnings.html");
    for (const [from, to] of [
      ["712-2026 MESSAGE", "1-2027 MESSAGE"],
      ["DATE:DEC 22 2026 TIME 1700", "DATE:JAN 01 2027 TIME 0500"],
      ["NRO:712<", "NRO:1<"],
      ...edits
    ] as const) {
      if (!page.includes(from)) {
        throw new Error(`${from} is not on the page`);
      }
      page = page.replace(from, to);
    }
    return page;
  }
  const BOTH = ["NAVAREAXVI-110-2026", "NAVAREAXVI-113-2026"];

  test.each<readonly [string, readonly (readonly [string, string])[], string, readonly string[]]>([
    ["1-2027 with NRO:1", [], "", BOTH],
    [
      "001-2027 with NRO:001",
      [
        ["1-2027", "001-2027"],
        ["NRO:1<", "NRO:001<"]
      ],
      "",
      BOTH
    ],
    ["1-2027 with NRO:001", [["NRO:1<", "NRO:001<"]], "", BOTH],
    [
      "the numbers of 2026 under IN FORCE:2027",
      [["IN FORCE:2026", "IN FORCE:2027"]],
      "NAVAREA XVI 110/26 is not of the year in force, 2027",
      BOTH
    ],
    [
      "a list for each year",
      [
        ["SERIE:110-113<br />", "SERIE:110-113<br />\r\nIN FORCE:2027<br />\r\nSERIE:1<br />"],
        ["NAVAREA XVI 110/26", "NAVAREA XVI 1/27<br />\r\nPERU<br />\r\nNAVAREA XVI 110/26"]
      ],
      'the newest bulletin does not have one "IN FORCE:" line',
      ["NAVAREAXVI-1-2027", ...BOTH]
    ],
    [
      "both years on one line",
      [["IN FORCE:2026", "IN FORCE:2026 2027"]],
      'the newest bulletin\'s NRO "1" or IN FORCE "2026 2027" does not read',
      BOTH
    ],
    [
      "a warning of 2027 under IN FORCE:2026",
      [
        ["SERIE:110-113<br />", "SERIE:1 110-113<br />"],
        ["NAVAREA XVI 110/26", "NAVAREA XVI 1/27<br />\r\nPERU<br />\r\nNAVAREA XVI 110/26"]
      ],
      "NAVAREA XVI 1/27 is not of the year in force, 2026",
      ["NAVAREAXVI-1-2027", ...BOTH]
    ]
  ])("%s: its warnings are read under their own years", async (_name, edits, detail, keys) => {
    const read = await readPage(firstOf2027(edits), Date.UTC(2027, 0, 1, 6));
    expect([
      read.outcome,
      read.outcome === "incomplete" ? read.failure.detail : "",
      read.warnings.map((w) => w.key)
    ]).toEqual([
      detail === "" ? "complete" : "incomplete",
      detail === "" ? "" : `the DHN NAVAREA XVI page: ${detail}`,
      keys
    ]);
  });

  test("a heading of the next year in a bulletin of 31 December is of that year, not of 1927", () => {
    expect([
      headingYear("27", 2026),
      headingYear("26", 2026),
      headingYear("25", 2026),
      headingYear("99", 2027),
      headingYear("00", 2099)
    ]).toEqual([2027, 2026, 2025, 1999, 2100]);
  });
});

describe("DHN Peru NAVAREA XVI reads that are not the whole list", () => {
  const STALE = Date.UTC(2026, 11, 12, 5) + 36 * 3_600_000;
  const cases: readonly (readonly [
    string,
    string | (() => Promise<Response>),
    string,
    string,
    number
  ])[] = [
    [
      "HTTP 500",
      async () => new Response("error", { status: 500 }),
      "httpStatus",
      "HTTP 500 from the DHN NAVAREA XVI page",
      0
    ],
    [
      "a network error",
      async () => {
        throw new TypeError("fetch failed");
      },
      "network",
      "the DHN NAVAREA XVI page: fetch failed",
      0
    ],
    [
      "a page cut off",
      PAGE.slice(0, PAGE.indexOf("680-2026")),
      "completenessMarker",
      "the DHN NAVAREA XVI page: the page does not end",
      0
    ],
    [
      "a bulletin without its title",
      PAGE.replace('<div class="accordion-title">685-2026 MESSAGE IN FORCE </div>', ""),
      "completenessMarker",
      "the DHN NAVAREA XVI page: the page has 11 bulletin titles and 12 bulletins",
      0
    ],
    [
      "a bulletin date that is no date",
      PAGE.replace("DATE:DEC 09 2026 TIME 1700 UTC", "DATE:DEC 32 2026 TIME 1700 UTC"),
      "completenessMarker",
      'the DHN NAVAREA XVI page: the bulletin "686-2026 MESSAGE IN FORCE" has no title or date that reads',
      0
    ],
    [
      "two bulletins of one date",
      PAGE.replace("DATE:DEC 09 2026 TIME 1700 UTC", "DATE:DEC 09 2026 TIME 0500 UTC"),
      "completenessMarker",
      "the DHN NAVAREA XVI page: two bulletins are dated 2026-12-09T05:00:00.000Z",
      0
    ],
    [
      "an older bulletin with a higher number",
      PAGE.replace("680-2026 MESSAGE IN FORCE", "692-2026 MESSAGE IN FORCE"),
      "completenessMarker",
      'the DHN NAVAREA XVI page: the bulletin "692-2026 MESSAGE IN FORCE" has a higher number than the latest dated one',
      0
    ],
    [
      "a newest bulletin without NNNN",
      inNewest("NNNN<br />", "<br />"),
      "completenessMarker",
      "the DHN NAVAREA XVI page: the newest bulletin is not a whole message from ZCZC to NNNN",
      0
    ],
    [
      "a newest bulletin whose ZCZC comes after its NNNN",
      inNewestEach([
        ["ZCZC<br />\r\n", ""],
        ["NNNN<br />\r\n", "NNNN<br />\r\nZCZC<br />\r\n"]
      ]),
      "completenessMarker",
      "the DHN NAVAREA XVI page: the newest bulletin is not a whole message from ZCZC to NNNN",
      0
    ],
    [
      "a newest bulletin dated before its ZCZC",
      inNewestEach([
        ["DATE:DEC 12 2026 TIME 0500 UTC<br />\r\n", ""],
        ["ZCZC<br />", "DATE:DEC 12 2026 TIME 0500 UTC<br />\r\nZCZC<br />"]
      ]),
      "completenessMarker",
      "the DHN NAVAREA XVI page: the newest bulletin is not a whole message from ZCZC to NNNN",
      0
    ],
    [
      "a newest bulletin whose NRO comes after its NNNN",
      inNewestEach([
        ["NRO:691<br />\r\n", ""],
        ["NNNN<br />\r\n", "NNNN<br />\r\nNRO:691<br />\r\n"]
      ]),
      "completenessMarker",
      'the DHN NAVAREA XVI page: the newest bulletin does not have one "NRO:" line',
      1
    ],
    [
      "a newest bulletin with two years in force",
      inNewest(
        "IN FORCE:2026<br />",
        "IN FORCE:2025<br />\r\nSERIE:045<br />\r\nIN FORCE:2026<br />"
      ),
      "completenessMarker",
      'the DHN NAVAREA XVI page: the newest bulletin does not have one "IN FORCE:" line',
      1
    ],
    [
      "a number named in force and not given",
      inNewest("SERIE:110<br />", "SERIE:109 110<br />"),
      "completenessMarker",
      "the DHN NAVAREA XVI page: the newest bulletin names 109 110 in force and gives 110",
      1
    ],
    [
      "a warning given and not named",
      inNewest("SERIE:110<br />", "SERIE:111<br />"),
      "completenessMarker",
      "the DHN NAVAREA XVI page: the newest bulletin names 111 in force and gives 110",
      1
    ],
    [
      "a warning of another year",
      inNewest("NAVAREA XVI 110/26<br />", "NAVAREA XVI 110/25<br />"),
      "completenessMarker",
      "the DHN NAVAREA XVI page: NAVAREA XVI 110/25 is not of the year in force, 2026",
      1
    ],
    [
      "a warning given twice",
      withWarnings("110", [
        "NAVAREA XVI 110/26",
        "PERU",
        "A",
        "",
        "NAVAREA XVI 110/26",
        "PERU",
        "B"
      ]),
      "completenessMarker",
      "the DHN NAVAREA XVI page: the newest bulletin names or gives a warning twice",
      2
    ],
    [
      "a SERIE with no number",
      inNewest("SERIE:110<br />", "SERIE:<br />"),
      "completenessMarker",
      'the DHN NAVAREA XVI page: the newest bulletin\'s SERIE "" is not a list of numbers',
      1
    ],
    [
      "text before the first warning",
      inNewest("NAVAREA XVI 110/26<br />", "NO CHANGES<br />\r\nNAVAREA XVI 110/26<br />"),
      "completenessMarker",
      'the DHN NAVAREA XVI page: the newest bulletin holds "NO CHANGES" before its first warning',
      1
    ],
    [
      "a heading that is no warning number",
      withWarnings("0", ["NAVAREA XVI 0/26", "PERU", "BUOY MISSING"]),
      "unmappedItems",
      'the DHN NAVAREA XVI page: 1 items not understood, first: "NAVAREA XVI 0/26" is no warning number',
      0
    ]
  ];

  test("a bulletin that does not end, at the page's end, leaves the page unread", async () => {
    // `slices` takes only entries that close: without the check, 690-2026 would read as the
    // newest and a complete list, though 691-2026 stands on the page after it, unended.
    const open = PAGE.slice(NEWEST, SECOND).replaceAll("</div>", "");
    const read = await readPage(WITHOUT_NEWEST.replace("</html>", `${open}\n</html>`));
    expect([
      read.outcome,
      read.outcome === "incomplete" ? read.failure.detail : "",
      read.warnings
    ]).toEqual(["incomplete", "the DHN NAVAREA XVI page: a bulletin on the page does not end", []]);
  });

  test("a newest bulletin whose message does not end leaves the page unread", async () => {
    // The message would take the next entry's `</div>` as its own, and every entry's count
    // of opens and closes would still agree.
    const entry = PAGE.slice(NEWEST, SECOND);
    const at = entry.indexOf("</div>", entry.indexOf('<div class="accordion-content">'));
    const read = await readPage(
      PAGE.slice(0, NEWEST) +
        entry.slice(0, at) +
        entry.slice(at + "</div>".length) +
        PAGE.slice(SECOND)
    );
    expect([
      read.outcome,
      read.outcome === "incomplete" ? read.failure.detail : "",
      read.warnings
    ]).toEqual(["incomplete", "the DHN NAVAREA XVI page: a bulletin on the page does not end", []]);
  });

  test("a heading of another year keeps its own key, and the 2026 warning is unchanged", async () => {
    let state = applyRead(emptyState(), await readPage(PAGE), DHN_NAVAREA_XVI);
    const before = projectAll(state, READ_AT).find((w) => w.key === "NAVAREAXVI-110-2026");
    const read = await readPage(inNewest("NAVAREA XVI 110/26<br />", "NAVAREA XVI 110/25<br />"));
    state = applyRead(state, read, DHN_NAVAREA_XVI);
    const after = projectAll(state, READ_AT).find((w) => w.key === "NAVAREAXVI-110-2026");
    expect([read.outcome, read.warnings.map((w) => [w.key, w.identifier]), after]).toEqual([
      "incomplete",
      [["NAVAREAXVI-110-2025", "NAVAREA XVI 110/25"]],
      before
    ]);
  });

  test("a page cut off after its bulletins keeps the newest one's warnings, and a first read adds them", async () => {
    const end = PAGE.indexOf("</html>");
    const read = await readPage(PAGE.slice(0, end - 2));
    expect([
      read.outcome,
      read.outcome === "incomplete" ? read.failure.detail : "",
      read.warnings.map((w) => w.key)
    ]).toEqual([
      "incomplete",
      "the DHN NAVAREA XVI page: the page does not end",
      ["NAVAREAXVI-110-2026"]
    ]);
    const state = applyRead(emptyState(), read, DHN_NAVAREA_XVI);
    expect(projectAll(state, READ_AT).filter((w) => w.state.status === "inForce")).toHaveLength(1);
  });

  test.each(cases)("%s: incomplete, with the reason", async (_name, body, kind, detail, kept) => {
    const read = await readPage(body);
    expect(read).toMatchObject({ outcome: "incomplete", failure: { kind, detail } });
    expect(read.warnings).toHaveLength(kept);
  });

  test("a newest bulletin 36 hours old or more is not the current list", async () => {
    expect((await readPage(PAGE, STALE - 1)).outcome).toBe("complete");
    expect(await readPage(PAGE, STALE)).toMatchObject({
      outcome: "incomplete",
      warnings: [{ key: "NAVAREAXVI-110-2026" }],
      failure: {
        kind: "completenessMarker",
        detail:
          "the DHN NAVAREA XVI page: the newest bulletin, 691-2026 of 2026-12-12T05:00:00.000Z, is 36 h old or more"
      }
    });
  });

  test("after a complete read, every failed read keeps both warnings in force", async () => {
    const earlier = Date.UTC(2026, 11, 11, 18);
    let state = applyRead(emptyState(), await readPage(WITHOUT_NEWEST, earlier), DHN_NAVAREA_XVI);
    const outcomes: string[] = [];
    for (const [, body] of cases) {
      const failed = await readPage(body, earlier + 60_000);
      outcomes.push(failed.outcome);
      state = applyRead(state, failed, DHN_NAVAREA_XVI);
    }
    expect(outcomes).toEqual(Array(cases.length).fill("incomplete"));
    // The bulletin that heads 110 as of 2025 gives it its own key, beside the 2026 one.
    expect(projectAll(state, earlier + 60_000).map((w) => [w.key, w.state.status])).toEqual([
      ["NAVAREAXVI-108-2026", "inForce"],
      ["NAVAREAXVI-110-2025", "inForce"],
      ["NAVAREAXVI-110-2026", "inForce"]
    ]);
  });

  test("the next bulletin, which no longer names 108/26, withdraws that one only", async () => {
    let state = applyRead(
      emptyState(),
      await readPage(WITHOUT_NEWEST, Date.UTC(2026, 11, 11, 18)),
      DHN_NAVAREA_XVI
    );
    const later = await readPage(PAGE);
    expect(later.outcome).toBe("complete");
    state = applyRead(state, later, DHN_NAVAREA_XVI);
    // 108/26 ended at 01:00 by its own text, before the next bulletin dropped it: its
    // status is expired either way, so the withdrawal is checked on its report.
    expect(
      projectAll(state, READ_AT).map((w) => [
        w.key,
        w.state.status,
        w.reports.map((r) => r.withdrawnAt)
      ])
    ).toEqual([
      ["NAVAREAXVI-108-2026", "expired", [later.at]],
      ["NAVAREAXVI-110-2026", "inForce", [undefined]]
    ]);
  });
});

describe("DHN Peru NAVAREA XVI grammar", () => {
  const MONTHS = [
    "JAN",
    "FEB",
    "MAR",
    "APR",
    "MAY",
    "JUN",
    "JUL",
    "AUG",
    "SEP",
    "OCT",
    "NOV",
    "DEC"
  ];
  const MESES = [
    "ENE",
    "FEB",
    "MAR",
    "ABR",
    "MAY",
    "JUN",
    "JUL",
    "AGO",
    "SET",
    "OCT",
    "NOV",
    "DIC"
  ];

  test("bulletinDateMs: a date and time in English or Spanish months, or none", () => {
    const wrong: string[] = [];
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 11 }),
        fc.integer({ min: 1, max: 31 }),
        fc.integer({ min: 1000, max: 9999 }),
        fc.integer({ min: 0, max: 25 }),
        fc.integer({ min: 0, max: 61 }),
        fc.boolean(),
        (month, day, year, hour, minute, spanish) => {
          const name = (spanish ? MESES : MONTHS)[month] ?? "";
          const line = `DATE:${name} ${String(day).padStart(2, "0")} ${year} TIME ${String(hour).padStart(2, "0")}${String(minute).padStart(2, "0")} UTC`;
          const d = new Date(0);
          d.setUTCFullYear(year, month, day);
          d.setUTCHours(hour, minute, 0, 0);
          const real =
            d.getUTCDate() === day && d.getUTCMonth() === month && hour < 24 && minute < 60;
          const got = bulletinDateMs(line);
          if (got !== (real ? d.getTime() : undefined)) {
            wrong.push(`${line}: ${String(got)}`);
          }
        }
      ),
      { numRuns: 500 }
    );
    expect(wrong).toEqual([]);
  });

  test("a position in degrees, minutes and seconds reads back as the point it writes", async () => {
    const wrong: string[] = [];
    const two = (n: number): string => String(n).padStart(2, "0");
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 24 }),
        fc.integer({ min: 0, max: 59 }),
        fc.integer({ min: 0, max: 599 }),
        fc.integer({ min: 66, max: 124 }),
        fc.integer({ min: 0, max: 59 }),
        fc.integer({ min: 0, max: 599 }),
        fc.constantFrom("", "A.", "PSN "),
        async (latD, latM, latS, lonD, lonM, lonS, before) => {
          const seconds = (s: number): string => `${two(Math.floor(s / 10))}.${s % 10}`;
          const lat = `${two(latD)}-${two(latM)}-${seconds(latS)}S`;
          const lon = `${String(lonD).padStart(3, "0")}-${two(lonM)}-${seconds(lonS)}W`;
          const read = await readPage(
            withWarnings("110", [
              "NAVAREA XVI 110/26",
              "PERU",
              "HIDRONAV-1",
              "WRECK",
              `${before}${lat} ${lon}`
            ])
          );
          const w = read.warnings[0];
          const shape = w?.geometry[0]?.shape;
          const want = [-(lonD + lonM / 60 + lonS / 36_000), -(latD + latM / 60 + latS / 36_000)];
          const at = shape?.type === "Point" ? shape.coordinates : undefined;
          if (
            read.outcome !== "complete" ||
            w?.geometry.length !== 1 ||
            w.unlocatedReason !== undefined ||
            at === undefined ||
            Math.abs((at[0] ?? NaN) - (want[0] ?? NaN)) > 1e-9 ||
            Math.abs((at[1] ?? NaN) - (want[1] ?? NaN)) > 1e-9
          ) {
            wrong.push(
              `${before}${lat} ${lon}: ${JSON.stringify([read.outcome, w?.geometry, w?.unlocatedReason])}`
            );
          }
        }
      ),
      { numRuns: 200 }
    );
    expect(wrong).toEqual([]);
  });
});

/**
 * The page is untrusted and read on the server's event loop: four times the text takes about
 * four times as long, never sixteen.
 */
describe("DHN pages are read in time linear in their text", () => {
  test("a warning text of tags that never close is read once", async () => {
    // Before the fix `<[^>]*>` searched the rest of the message again from each `<`.
    const pages = new Map(
      [4_000, 16_000].map((n) => [
        n,
        withWarnings("110", ["NAVAREA XVI 110/26", "PERU", "<".repeat(n)])
      ])
    );
    const read = await readPage(pages.get(4_000) ?? "");
    expect(read.warnings[0]?.text.en).toBe(`NAVAREA XVI 110/26\nPERU\n${"<".repeat(4_000)}`);
    const g = await growth(async (n) => readPage(pages.get(n) ?? ""), 4_000, 16_000);
    expect(g).toBeLessThan(8);
  });
});
