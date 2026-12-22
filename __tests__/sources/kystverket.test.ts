import fc from "fast-check";
import { shapePositions, type Position } from "../../src/foundation/geometry";
import type { SourceRead, WarningObservation } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import type { SourceAdapter } from "../../src/sources/adapter";
import { gridRows, stateItemCount } from "../../src/sources/aspnet-grid";
import {
  coastalRow,
  coastalTimeMs,
  inForceList,
  KYSTVERKET_COASTAL,
  KYSTVERKET_NAVAREA_XIX,
  kystverketCoastal,
  kystverketNavareaXix,
  readNavareaCancels
} from "../../src/sources/kystverket";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { readPositions } from "../../src/text/position";
import { growth } from "../helpers/growth";
import { context, fixture } from "../helpers/make";

/** Against the two pages read on 2026-12-12 11:07 UTC, recorded in fixtures/kystverket-*. */

const READ_AT = Date.UTC(2026, 11, 12, 11, 8);
const NAVAREA = fixture("kystverket-navarea-xix/2026-12-12/navareaxixvarsler.html");
const COASTAL = fixture("kystverket-coastal/2026-12-12/navigasjonsvarsler.html");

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

const ITEM_COUNT = Buffer.from("\x1e\x0b_!ItemCount", "latin1");

/** The page with the bytes of its `__VIEWSTATE` changed by `edit`. */
function withState(page: string, edit: (state: Buffer) => void): string {
  return page.replace(/(id="__VIEWSTATE" value=")([^"]*)"/, (_m, head: string, b64: string) => {
    const state = Buffer.from(b64, "base64");
    edit(state);
    return `${head}${state.toString("base64")}"`;
  });
}

/** The page with its `__VIEWSTATE` row count set to `n` (under 128, one byte as recorded). */
function withCount(page: string, n: number): string {
  return withState(page, (state) => {
    state[state.indexOf(ITEM_COUNT) + ITEM_COUNT.length + 1] = n;
  });
}

/** The grid row that holds `cell` (`>489</td>`, `>142/26</td>`), from its `<tr` to its `</tr>`. */
function rowOf(page: string, cell: string): { start: number; end: number } {
  const at = page.indexOf(cell);
  const start = page.lastIndexOf("<tr class=", at);
  const nested = page.indexOf("</table></td>", at);
  const next = page.indexOf("<tr class=", at + 1);
  const inner = nested >= 0 && (next < 0 || nested < next) ? nested : at;
  return { start, end: page.indexOf("</tr>", inner) + "</tr>".length };
}

function withoutRow(page: string, cell: string): string {
  const { start, end } = rowOf(page, cell);
  return page.slice(0, start) + page.slice(end);
}

const same = (a: Position, b: Position): boolean => a[0] === b[0] && a[1] === b[1];

describe("Kystverket adapters on the pages recorded on 2026-12-12", () => {
  test("read their own pages and carry Kystverket's attribution, no licence stated", async () => {
    const urls: string[] = [];
    await kystverketNavareaXix.read(context(answering(NAVAREA, urls), READ_AT));
    await kystverketCoastal.read(context(answering(COASTAL, urls), READ_AT));
    expect(urls).toEqual([
      "https://kyvreports.kystverket.no/NavcoReport/navareaxixvarsler.aspx",
      "https://kyvreports.kystverket.no/NavcoReport/navigasjonsvarsler.aspx"
    ]);
    expect(
      [KYSTVERKET_NAVAREA_XIX, KYSTVERKET_COASTAL].map((d) => [d.id, d.attribution, d.licence])
    ).toEqual([
      [
        "kystverket-navarea-xix",
        "Norwegian Coastal Administration (Kystverket)",
        "terms not stated by the service"
      ],
      [
        "kystverket-coastal",
        "Norwegian Coastal Administration (Kystverket)",
        "terms not stated by the service"
      ]
    ]);
  });

  test("the NAVAREA XIX page is complete: the four numbers its bulletin 145/26 lists", async () => {
    const read = await readPage(kystverketNavareaXix, NAVAREA);
    expect([read.outcome, read.at]).toEqual(["complete", toIso(READ_AT)]);
    expect(
      read.warnings.map((w) => [w.key, w.identifier, w.authority, w.kind, w.issued, w.cancels])
    ).toEqual([
      [
        "NAVAREAXIX-145-2026",
        "NAVAREA XIX 145/26",
        "NAVAREA XIX",
        "navarea",
        "2026-12-12T06:30:00.000Z",
        ["NAVAREAXIX-143-2026"]
      ],
      [
        "NAVAREAXIX-144-2026",
        "NAVAREA XIX 144/26",
        "NAVAREA XIX",
        "navarea",
        "2026-12-10T18:30:00.000Z",
        []
      ],
      [
        "NAVAREAXIX-142-2026",
        "NAVAREA XIX 142/26",
        "NAVAREA XIX",
        "navarea",
        "2026-12-02T18:30:00.000Z",
        ["NAVAREAXIX-138-2026"]
      ],
      [
        "NAVAREAXIX-114-2026",
        "NAVAREA XIX 114/26",
        "NAVAREA XIX",
        "navarea",
        "2026-12-09T18:30:00.000Z",
        ["NAVAREAXIX-45-2026"]
      ]
    ]);
    expect(
      read.warnings.filter(
        (w) =>
          !(w.text.en ?? "").startsWith(`${w.identifier}\n`) ||
          w.link !== KYSTVERKET_NAVAREA_XIX.licenceUrl
      )
    ).toEqual([]);
    // `CANCEL THIS MSG 152200 DEC 26 UTC` writes UTC after the year: 144/26 ends then.
    expect(
      read.warnings.filter((w) => w.validUntil !== undefined).map((w) => [w.key, w.validUntil])
    ).toEqual([["NAVAREAXIX-144-2026", "2026-12-15T22:00:00.000Z"]]);
  });

  test("the text is the cell's, with its line breaks and no markup", async () => {
    const read = await readPage(kystverketNavareaXix, NAVAREA);
    expect(warning(read, "NAVAREAXIX-145-2026").text).toEqual({
      en:
        "NAVAREA XIX 145/26\n1. NAVAREA XIX WARNINGS INFORCE AT 111905 UTC DEC 26\n" +
        "2026 SERIES: 114, 142, 144, 145.\n2. CANCEL NAVAREA XIX 143/26"
    });
    const t114 = warning(read, "NAVAREAXIX-114-2026").text.en ?? "";
    expect(t114.split("\n").slice(1, 5)).toEqual([
      "1.THE NORWEGIAN GOVERNMENT HAS DECIDED THAT RUSSIAN FISHING VESSELS ONLY HAVE ACCESS TO THE FOLLOWING THREE PORTS ON THE NORWEGIAN MAINLAND:",
      "A.BAATSFJORD (NOBJF)",
      "B.KIRKENES (NOKKN)",
      "C.TROMSOE (NOTOS)"
    ]);
  });

  test("each NAVAREA warning is located, or unlocated with its reason", async () => {
    const read = await readPage(kystverketNavareaXix, NAVAREA);
    expect(
      read.warnings.map((w) => [w.key, w.geometry.map((g) => g.shape.type), w.unlocatedReason])
    ).toEqual([
      ["NAVAREAXIX-145-2026", [], "the text gives no position"],
      // `AREA BOUNDED BY:` and corners lettered `A:` to `E:`: one area.
      ["NAVAREAXIX-144-2026", ["Polygon"], undefined],
      [
        "NAVAREAXIX-142-2026",
        ["Point", "Point", "Point", "Point", "Point"],
        'the shapes do not show all the text states: "500 METRE SAFETY ZONE" is a distance to keep clear, which is not drawn'
      ],
      ["NAVAREAXIX-114-2026", [], "the text gives no position"]
    ]);
  });

  test("the coastal page is complete: as many rows as its own row count, 15", async () => {
    const read = await readPage(kystverketCoastal, COASTAL);
    expect([read.outcome, read.warnings.length]).toEqual(["complete", 15]);
    const w = warning(read, "KYSTVERKET-490-2026");
    expect(w).toEqual({
      key: "KYSTVERKET-490-2026",
      authority: "Kystverket",
      identifier: "490/2026",
      kind: "coastal",
      text: {
        en: "RYVINGEN LIGHTHOUSE 57-58.08N 007-29.49E IS UNLIT.",
        no: "RYVINGEN FYR 57-58.08N 007-29.49E ER SLUKKET"
      },
      issued: "2026-12-12T02:52:00.000Z",
      cancels: [],
      geometry: [
        {
          provenance: "parsed",
          shape: { type: "Point", coordinates: [7 + 29.49 / 60, 57 + 58.08 / 60] },
          span: { lang: "en", start: 20, end: 40 }
        }
      ],
      link: "https://kyvreports.kystverket.no/NavcoReport/navigasjonsvarsler.aspx"
    });
    // Character references are decoded in both languages.
    expect(warning(read, "KYSTVERKET-484-2026").text.no).toBe(
      "ØSTRE TØRRBÅEN LYSBOEYE 67-47.28N 014-30.90E ER SLUKKET"
    );
    const odd = read.warnings.filter(
      (x) =>
        x.geometry.length !== 1 ||
        x.unlocatedReason !== undefined ||
        x.text.en === undefined ||
        x.text.no === undefined ||
        x.issued === undefined
    );
    expect(odd).toEqual([]);
  });

  test("no position without the span of text it was read from", async () => {
    const all = [
      ...(await readPage(kystverketNavareaXix, NAVAREA)).warnings,
      ...(await readPage(kystverketCoastal, COASTAL)).warnings
    ];
    const mismatched: string[] = [];
    let shapes = 0;
    for (const w of all) {
      for (const g of w.geometry) {
        shapes += 1;
        const span = g.provenance === "parsed" ? g.span : undefined;
        const spanText = (w.text[span?.lang ?? ""] ?? "").slice(span?.start, span?.end);
        const read = readPositions(spanText).positions.map((p) => p.position);
        const positions = shapePositions(g.shape);
        if (read.length !== positions.length || !read.every((p, i) => same(p, positions[i]!))) {
          mismatched.push(`${w.key}: ${JSON.stringify(spanText)}`);
        }
      }
    }
    expect([mismatched, shapes]).toEqual([[], 21]);
  });
});

describe("Kystverket reads that are not whole are incomplete and keep what they read", () => {
  test("an HTTP error, a network error or a page without the table", async () => {
    const down = await readPage(kystverketCoastal, async () => new Response("", { status: 503 }));
    const network = await readPage(kystverketNavareaXix, async () => {
      throw new TypeError("fetch failed");
    });
    const other = await readPage(kystverketCoastal, "<html><body>Server Error</body></html>");
    expect(
      [down, network, other].map((r) => [
        r.outcome,
        r.outcome === "incomplete" ? r.failure : undefined,
        r.warnings.length
      ])
    ).toEqual([
      ["incomplete", { kind: "httpStatus", detail: "HTTP 503 from the coastal page" }, 0],
      ["incomplete", { kind: "network", detail: "the NAVAREA XIX page: fetch failed" }, 0],
      [
        "incomplete",
        { kind: "parse", detail: "the coastal page: the page has no warning table" },
        0
      ]
    ]);
  });

  test("a second warning grid, closed or not, gives no warnings", async () => {
    // Only the first grid is read; a row moved to a second, with the row count to match the
    // first, must not read as gone from the list.
    const { start, end } = rowOf(COASTAL, ">489</td>");
    const moved = withCount(withoutRow(COASTAL, ">489</td>"), 14);
    const pages = ["", "</table>"].map((close) =>
      moved.replace(
        "</html>",
        `<table id="GridView1">${COASTAL.slice(start, end)}${close}\n</html>`
      )
    );
    const outcomes = await Promise.all(pages.map((p) => readPage(kystverketCoastal, p)));
    expect(
      outcomes.map((r) => [
        r.outcome,
        r.outcome === "incomplete" ? r.failure : undefined,
        r.warnings.length
      ])
    ).toEqual(
      pages.map(() => [
        "incomplete",
        { kind: "parse", detail: "the coastal page: the page has more than one warning table" },
        0
      ])
    );
  });

  test("a page cut off anywhere before its end is never complete", async () => {
    const end = (page: string): number => page.indexOf("</html>") + "</html>".length;
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(
          { adapter: kystverketCoastal, page: COASTAL },
          { adapter: kystverketNavareaXix, page: NAVAREA }
        ),
        fc.double({ min: 0, max: 1, noNaN: true, maxExcluded: true }),
        async ({ adapter, page }, f) => {
          const read = await readPage(adapter, page.slice(0, Math.floor(f * end(page))));
          return read.outcome === "incomplete";
        }
      ),
      { numRuns: 200 }
    );
  });

  test("a row removed or added against the page's own row count", async () => {
    const removed = await readPage(kystverketCoastal, withoutRow(COASTAL, ">489</td>"));
    const { start, end } = rowOf(COASTAL, ">489</td>");
    const twice = COASTAL.slice(0, end) + COASTAL.slice(start, end) + COASTAL.slice(end);
    const added = await readPage(kystverketCoastal, twice);
    const noCount = await readPage(
      kystverketCoastal,
      withState(COASTAL, (state) => {
        state.write("x", state.indexOf(ITEM_COUNT) + ITEM_COUNT.length - 1, "latin1");
      })
    );
    const stateless = await readPage(kystverketCoastal, COASTAL.replace('id="__VIEWSTATE"', ""));
    expect(
      [removed, added, noCount, stateless].map((r) => [
        r.outcome,
        r.outcome === "incomplete" ? r.failure.detail : undefined,
        r.warnings.length
      ])
    ).toEqual([
      ["incomplete", "the coastal page: the page states 15 rows and 14 were read", 14],
      ["incomplete", "the coastal page: the page states 15 rows and 16 were read", 15],
      ["incomplete", "the coastal page: the page states no row count", 15],
      ["incomplete", "the coastal page: the page states no row count", 15]
    ]);
  });

  test("a row read twice, a row not read and a time not read, with the count to match", async () => {
    const { start, end } = rowOf(COASTAL, ">489</td>");
    const twice = withCount(
      COASTAL.slice(0, end) + COASTAL.slice(start, end) + COASTAL.slice(end),
      16
    );
    const garbled = COASTAL.replace('<td width="3%">489</td>', '<td width="3%">489a</td>');
    const time = COASTAL.replace("11.12.2026 09:07 UTC", "11.12.2026 9:07");
    const details = [];
    for (const page of [twice, garbled, time]) {
      const read = await readPage(kystverketCoastal, page);
      details.push([
        read.outcome === "incomplete" ? read.failure : undefined,
        read.warnings.length,
        read.warnings.find((w) => w.key === "KYSTVERKET-489-2026")?.issued
      ]);
    }
    expect(details).toEqual([
      [
        {
          kind: "unmappedItems",
          detail: "the coastal page: 1 items not understood, first: 489/2026 is listed twice"
        },
        15,
        "2026-12-11T09:07:00.000Z"
      ],
      [
        {
          kind: "unmappedItems",
          detail:
            'the coastal page: 1 items not understood, first: a row that is not year, number, time and text: "2026 | 489a | 11.12.2026 09:07 UTC | TROMSØ BRU LANTERNER 69"'
        },
        14,
        undefined
      ],
      [
        {
          kind: "unmappedItems",
          detail:
            'the coastal page: 1 items not understood, first: the time of 489/2026, "11.12.2026 9:07", does not read'
        },
        15,
        undefined
      ]
    ]);
  });

  test("a changed heading, a row of another kind, or more in the table than rows", async () => {
    const swapped = COASTAL.replace(
      '<th class="Header" align="left" scope="col">Varsel</th><th class="Header" align="left" scope="col">Warning</th>',
      '<th class="Header" align="left" scope="col">Warning</th><th class="Header" align="left" scope="col">Varsel</th>'
    );
    const pager = COASTAL.replace("\t</table>", '<tr class="Pager"><td>1 2</td></tr></table>');
    const stray = COASTAL.replace("\t</table>", "<b>more on page 2</b></table>");
    const unclosed = COASTAL.replace("\t</table>", "");
    const headStart = COASTAL.indexOf("<tr>", COASTAL.indexOf('id="GridView1"'));
    const headless =
      COASTAL.slice(0, headStart) + COASTAL.slice(COASTAL.indexOf("</tr>", headStart) + 5);
    const cut = COASTAL.replace(/<\/html>\s*$/, "");
    const navCut = NAVAREA.replace(/<\/html>\s*$/, "");
    const details = [];
    for (const [adapter, page] of [
      [kystverketCoastal, swapped],
      [kystverketCoastal, pager],
      [kystverketCoastal, headless],
      [kystverketCoastal, cut],
      [kystverketNavareaXix, navCut],
      [kystverketCoastal, stray],
      [kystverketCoastal, unclosed]
    ] as const) {
      const read = await readPage(adapter, page);
      details.push([
        read.outcome === "incomplete" ? read.failure : undefined,
        read.warnings.length
      ]);
    }
    // A grid that closes gives every item row's warning, so a first read adds them; one that
    // does not close, or holds more than rows, gives none.
    expect(details).toEqual([
      [
        {
          kind: "parse",
          detail:
            "the coastal page: the table's heading is not Navco År, Nr, Kunngjort, Varsel, Warning"
        },
        15
      ],
      [{ kind: "parse", detail: 'the coastal page: the table has a row <tr class="Pager">' }, 15],
      [
        {
          kind: "parse",
          detail:
            "the coastal page: the table's heading is not Navco År, Nr, Kunngjort, Varsel, Warning"
        },
        15
      ],
      [{ kind: "parse", detail: "the coastal page: the page does not end with </html>" }, 15],
      [{ kind: "parse", detail: "the NAVAREA XIX page: the page does not end with </html>" }, 4],
      [
        {
          kind: "parse",
          detail: "the coastal page: the warning table holds something besides its rows"
        },
        0
      ],
      [{ kind: "parse", detail: "the coastal page: the warning table does not close" }, 0]
    ]);
    const first = applyRead(
      emptyState(),
      await readPage(kystverketCoastal, cut),
      KYSTVERKET_COASTAL
    );
    expect(projectAll(first, READ_AT).length).toBe(15);
  });

  test("the NAVAREA bulletin: a listed number missing, no bulletin, or a list that does not read", async () => {
    const missing = withCount(withoutRow(NAVAREA, ">142/26</td>"), 3);
    const noBulletin = withCount(withoutRow(NAVAREA, ">145/26</td>"), 3);
    const unreadable = NAVAREA.replace(
      "2026 SERIES: 114, 142, 144, 145.",
      "2026 SERIES: 114, 142 AND OTHERS"
    );
    const details = [];
    for (const page of [missing, noBulletin, unreadable]) {
      const read = await readPage(kystverketNavareaXix, page);
      details.push([
        read.outcome === "incomplete" ? read.failure : undefined,
        read.warnings.map((w) => w.key)
      ]);
    }
    expect(details).toEqual([
      [
        {
          kind: "completenessMarker",
          detail:
            "the NAVAREA XIX page: NAVAREA XIX 145/26 lists 142/2026, which the page does not hold"
        },
        ["NAVAREAXIX-145-2026", "NAVAREAXIX-144-2026", "NAVAREAXIX-114-2026"]
      ],
      [
        {
          kind: "completenessMarker",
          detail: "the NAVAREA XIX page: the page has no in-force bulletin"
        },
        ["NAVAREAXIX-144-2026", "NAVAREAXIX-142-2026", "NAVAREAXIX-114-2026"]
      ],
      [
        {
          kind: "completenessMarker",
          detail:
            'the NAVAREA XIX page: the in-force list of NAVAREA XIX 145/26 does not read: "2026 SERIES: 114, 142 AND OTHERS" is not a list of numbers'
        },
        ["NAVAREAXIX-145-2026", "NAVAREAXIX-144-2026", "NAVAREAXIX-142-2026", "NAVAREAXIX-114-2026"]
      ]
    ]);
  });

  test("a listed number cancelled by a warning on the page is accounted for", async () => {
    const page = withCount(
      withoutRow(NAVAREA, ">142/26</td>").replace(
        "2. CANCEL NAVAREA XIX 45/26",
        "2. CANCEL NAVAREA XIX 45/26 AND 142/26"
      ),
      3
    );
    const read = await readPage(kystverketNavareaXix, page);
    expect([read.outcome, warning(read, "NAVAREAXIX-114-2026").cancels]).toEqual([
      "complete",
      ["NAVAREAXIX-45-2026", "NAVAREAXIX-142-2026"]
    ]);
  });

  test("a row whose text names another number than its own is not read", async () => {
    const page = NAVAREA.replace("<td>NAVAREA XIX 144/26<BR />", "<td>NAVAREA XIX 141/26<BR />");
    const read = await readPage(kystverketNavareaXix, page);
    expect([
      read.outcome === "incomplete" ? read.failure : undefined,
      read.warnings.length
    ]).toEqual([
      {
        kind: "unmappedItems",
        detail:
          "the NAVAREA XIX page: 1 items not understood, first: the row numbered 144/26 holds the text of NAVAREA XIX 141/26"
      },
      3
    ]);
  });

  test("an incomplete read after a complete one withdraws nothing", async () => {
    let state = applyRead(
      emptyState(),
      await readPage(kystverketCoastal, COASTAL),
      KYSTVERKET_COASTAL
    );
    const later = READ_AT + 30 * 60_000;
    const cut = await readPage(kystverketCoastal, withoutRow(COASTAL, ">489</td>"), later);
    expect(cut.outcome).toBe("incomplete");
    state = applyRead(state, cut, KYSTVERKET_COASTAL);
    const w = projectAll(state, later).find((x) => x.key === "KYSTVERKET-489-2026");
    expect([w?.state, w?.reports[0]?.withdrawnAt]).toEqual([{ status: "inForce" }, undefined]);
  });
});

describe("Kystverket NAVAREA XIX page of another time", () => {
  /** The newest item: bulletin 145/26, `120630 UTC dec 26`. */
  const NEWEST = Date.UTC(2026, 11, 12, 6, 30);
  const TWO_WEEKS = 14 * 86_400_000;

  test("a page whose newest item is over 14 days old withdraws nothing", async () => {
    const kept = await readPage(kystverketNavareaXix, NAVAREA, NEWEST + TWO_WEEKS);
    const old = await readPage(kystverketNavareaXix, NAVAREA, NEWEST + TWO_WEEKS + 1);
    expect([kept.outcome, old.outcome, old.warnings.length]).toEqual(["complete", "incomplete", 4]);
    expect(old.outcome === "incomplete" && old.failure.detail).toBe(
      "the NAVAREA XIX page: the newest item is of 2026-12-12T06:30:00.000Z, more than 14 days before the read"
    );
  });

  test("a bulletin that is late, or of a mistyped year, beside a newer warning is no stale page", async () => {
    // 145/26 with last year's date, as is easily typed in January: 144/26 is newer.
    const page = NAVAREA.replace("120630 UTC dec 26", "120630 UTC dec 25");
    expect(page).not.toBe(NAVAREA);
    expect((await readPage(kystverketNavareaXix, page)).outcome).toBe("complete");
  });
});

describe("Kystverket page grammar", () => {
  /** A `__VIEWSTATE` value whose bytes hold `_!ItemCount` as ASP.NET writes `n`. */
  function viewState(n: number, before: number[], after: number[]): string {
    const count: number[] = [];
    if (n === 0) {
      count.push(0x66);
    } else {
      count.push(0x02);
      for (let v = n; ; v = Math.floor(v / 128)) {
        count.push((v % 128) | (v >= 128 ? 0x80 : 0));
        if (v < 128) {
          break;
        }
      }
    }
    const bytes = Buffer.concat([
      Buffer.from(before),
      ITEM_COUNT,
      Buffer.from(count),
      Buffer.from(after)
    ]);
    return `<input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="${bytes.toString("base64")}" />`;
  }

  test("the row count reads back as written, for any count", () => {
    const bytes = fc.array(fc.integer({ min: 0, max: 255 }), { maxLength: 40 });
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2 ** 31 - 1 }), bytes, bytes, (n, before, after) => {
        return stateItemCount(viewState(n, before, after)) === n;
      }),
      { numRuns: 500 }
    );
    expect([stateItemCount(NAVAREA), stateItemCount(COASTAL)]).toEqual([4, 15]);
  });

  test("a row count written twice is no count", () => {
    const one = viewState(3, [], []);
    const value = /value="([^"]*)"/.exec(one)?.[1] ?? "";
    const doubled = Buffer.concat([
      Buffer.from(value, "base64"),
      Buffer.from(value, "base64")
    ]).toString("base64");
    expect(stateItemCount(one.replace(value, doubled))).toBeUndefined();
  });

  test("an in-force list reads back as written, one line per year", () => {
    const years = fc.uniqueArray(fc.integer({ min: 2000, max: 2099 }), {
      minLength: 1,
      maxLength: 3
    });
    fc.assert(
      fc.property(
        years,
        fc.array(fc.array(fc.integer({ min: 1, max: 9999 }), { maxLength: 30 }), {
          minLength: 3,
          maxLength: 3
        }),
        fc.boolean(),
        (ys, numbers, stop) => {
          const lines = ys.map((y, i) => {
            const ns = numbers[i] ?? [];
            return `${y} SERIES: ${ns.length === 0 ? "NIL" : ns.join(", ")}${stop ? "." : ""}`;
          });
          const text = `NAVAREA XIX 1/26\n1. NAVAREA XIX WARNINGS INFORCE AT 111905 UTC DEC 26\n${lines.join("\n")}\n2. CANCEL NAVAREA XIX 2/26`;
          const want = ys.flatMap((y, i) =>
            (numbers[i] ?? []).map((n) => ({ year: y, number: n }))
          );
          return JSON.stringify(inForceList(text)) === JSON.stringify(want);
        }
      ),
      { numRuns: 300 }
    );
  });

  test("a coastal time reads back as written, and a date not in the calendar is no time", () => {
    const pad = (n: number, w = 2): string => String(n).padStart(w, "0");
    fc.assert(
      fc.property(
        fc.date({ min: new Date(0), max: new Date(Date.UTC(9999, 0)), noInvalidDate: true }),
        (d) => {
          const ms = Math.floor(d.getTime() / 60_000) * 60_000;
          const t = new Date(ms);
          const written = `${pad(t.getUTCDate())}.${pad(t.getUTCMonth() + 1)}.${pad(t.getUTCFullYear(), 4)} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())} UTC`;
          return coastalTimeMs(written) === ms;
        }
      ),
      { numRuns: 300 }
    );
    expect(
      [
        "30.02.2026 10:00 UTC",
        "11.12.2026 24:00 UTC",
        "11.12.2026 09:07",
        "1.12.2026 09:07 UTC"
      ].map(coastalTimeMs)
    ).toEqual([undefined, undefined, undefined, undefined]);
  });

  test("NAVAREA cancellations read back as written, never the warning's own", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 1, max: 9999 }), { minLength: 1, maxLength: 6 }),
        fc.constantFrom(", ", " AND ", ", AND ", " & "),
        (numbers, sep) => {
          const own = numbers[0] ?? 1;
          const text = `CANCEL NAVAREA XIX ${numbers.map((n) => `${n}/26`).join(sep)}`;
          const keys = readNavareaCancels(text, `NAVAREAXIX-${own}-2026` as never);
          return (
            JSON.stringify(keys) ===
            JSON.stringify(numbers.slice(1).map((n) => `NAVAREAXIX-${n}-2026`))
          );
        }
      ),
      { numRuns: 300 }
    );
  });

  test("rows inside a cell's own table are not the grid's", () => {
    const rows = gridRows(NAVAREA);
    expect(typeof rows === "string" ? rows : rows.map((r) => r.tag)).toEqual([
      "<tr>",
      '<tr class="Item">',
      '<tr class="Item">',
      '<tr class="Item">',
      '<tr class="Item">'
    ]);
  });
});

/**
 * Fetched pages are untrusted and read on the server's event loop: four times the page takes
 * about four times as long, never sixteen. Both inputs fit well under the 5 MiB fetch limit.
 */
describe("Kystverket pages are read in time linear in their size", () => {
  test("tags that never close after many rows end the search once", async () => {
    // Before the fix each unclosed `<tr ` searched the rest of the page for `>` (1.2 s at 64 kB).
    // The rows ahead are as many at each size, so the time measured is that of the tags: one
    // search now, where it was one for each tag. Rows growing with `n` made the ratio that of
    // their memory, 8.8 on a macOS runner.
    const page = (n: number): string =>
      `<table id="GridView1">${"<tr></tr>".repeat(1_000)}${"<tr ".repeat(n)}`;
    expect(gridRows(page(20_000))).toBe("the warning table does not close");
    const pages = new Map([5_000, 20_000].map((n) => [n, page(n)]));
    const g = await growth(async (n) => gridRows(pages.get(n) ?? ""), 5_000, 20_000);
    expect(g).toBeLessThan(8);
  });

  test("a row of many cells is refused without being copied once for each cell", async () => {
    // Before the fix the row was rebuilt for each cell before its five were counted.
    // Each cell is still read once, so the shortest of five runs is taken to leave out a pause
    // for memory. The old loop grew 54 times here.
    const row = (n: number): string => "<td>x</td> ".repeat(n);
    expect(coastalRow(row(20_000))).toMatch(/^a row that is not year, number, time and text/);
    const rows = new Map([5_000, 20_000].map((n) => [n, row(n)]));
    const g = await growth(async (n) => coastalRow(rows.get(n) ?? ""), 5_000, 20_000, 5);
    expect(g).toBeLessThan(8);
  });
});
