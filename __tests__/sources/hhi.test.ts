import fc from "fast-check";
import type { SourceRead, WarningObservation } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import { warningKey } from "../../src/foundation/key";
import { HHI_HR, HHI_PAGE, hhiHr, inForceMs, readBulletin, readTable } from "../../src/sources/hhi";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { readPositions } from "../../src/text/position";
import { growth } from "../helpers/growth";
import { context, fixture } from "../helpers/make";

/**
 * Against the page read on 2026-12-12 11:08 UTC and the Internet Archive's copy of the page of
 * 2026-06-18, which holds an in-force bulletin; both in fixtures/hhi-hr/.
 */

const READ_AT = Date.parse("2026-12-12T11:08:07Z");
const PAGE = fixture("hhi-hr/2026-12-12/radio-navigational-warnings.html");
/** Three hours after the Internet Archive took its copy. */
const JUNE_AT = Date.parse("2026-06-18T17:14:00Z");
const JUNE = fixture("hhi-hr/2026-06-18/radio-navigational-warnings.html");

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
  return hhiHr.read(context(answering(body), nowMs));
}

function warning(read: SourceRead, key: string): WarningObservation {
  const found = read.warnings.find((w) => w.key === key);
  if (found === undefined) {
    throw new Error(`${key} not in the read`);
  }
  return found;
}

function failureOf(read: SourceRead): string {
  return read.outcome === "incomplete" ? `${read.failure.kind}: ${read.failure.detail}` : "";
}

/** The page without the row of warning `number`. */
function withoutRow(page: string, number: number): string {
  const at = page.indexOf(`<h4 class="o-item-id">${number}</h4>`);
  const start = page.lastIndexOf('<tr class="c-table__row">', at);
  const end = page.indexOf("</tr>", at) + "</tr>".length;
  return page.slice(0, start) + page.slice(end);
}

/** The row of warning `number`, as the page writes it. */
function rowOf(page: string, number: number): string {
  const at = page.indexOf(`<h4 class="o-item-id">${number}</h4>`);
  const start = page.lastIndexOf('<tr class="c-table__row">', at);
  return page.slice(start, page.indexOf("</tr>", at) + "</tr>".length);
}

const DECEMBER = [455, 453, 450, 444, 437, 436, 423, 399, 393, 384];

describe("HHI adapter on the recorded pages", () => {
  test("reads the one page; its area says the HHI does not call it official", async () => {
    const urls: string[] = [];
    await hhiHr.read(context(answering(PAGE, urls), READ_AT));
    expect(urls).toEqual(["https://www.hhi.hr/en/e-services/radio-navigational-warnings"]);
    expect([HHI_HR.id, HHI_HR.licence, HHI_HR.attribution]).toEqual([
      "hhi-hr",
      "terms not stated by the service",
      "Hydrographic Institute of the Republic of Croatia (HHI)"
    ]);
    expect(HHI_HR.area).toContain("not official information for the safety of navigation");
    expect(inForceMs(PAGE)).toBe(Date.UTC(2026, 11, 11, 15, 7));
  });

  test("is complete with the 10 warnings in force, each with text, identifier, area and link", async () => {
    const read = await readPage(PAGE);
    expect([read.outcome, failureOf(read), read.at]).toEqual(["complete", "", toIso(READ_AT)]);
    expect(read.warnings.map((w) => w.key)).toEqual(DECEMBER.map((n) => `HHI-${n}-2026`));
    const bad = read.warnings.filter(
      (w) =>
        (w.text.en ?? "") === "" ||
        w.link !== HHI_PAGE ||
        w.identifier !== `${w.key.split("-")[1] ?? ""}/2026` ||
        w.authority !== "HHI" ||
        w.area === undefined
    );
    expect(bad.map((w) => w.key)).toEqual([]);
    expect(read.warnings.map((w) => w.kind)).toEqual([
      "local",
      "local",
      "local",
      "coastal",
      "coastal",
      "coastal",
      "local",
      "local",
      "local",
      "local"
    ]);
  });

  test("keeps the text, region, place and date as the page gives them", async () => {
    const read = await readPage(PAGE);
    const w = warning(read, "HHI-455-2026");
    expect([w.text.en, w.area, w.locality, w.issued, w.validUntil, w.cancels]).toEqual([
      "SV. PETAR ISLAND, W FROM SUPETARSKI POINT, LIGHTED MARK LL 264,6 / E3042,5 IN 44-28,10N 014-32,45E, UNLIT.\nWIDE BERTH REQUESTED.",
      "NORTH ADRIATIC",
      "ILOVIČKA VRATA",
      "2026-12-11T00:00:00.000Z",
      undefined,
      []
    ]);
    const platform = warning(read, "HHI-444-2026");
    expect([platform.area, platform.locality, platform.text.en]).toEqual([
      "NORTH ADRIATIC",
      undefined,
      "PLATFORM IRENA 3, IN POSITION 45-03,66N 013 07,57E (WGS84), ESTABLISHED AND MARKED:\nA) TWO WHITE LIGHTS, CHARACTERISTIC: MO (U) W 15 SECONDS 10 MILES.\nB) TWO 2 RED LIGHTS, CHARACTERISTIC: AERO FR.\nWIDE BERTH REQUESTED."
    ]);
  });

  test("locates 7 warnings and lists 3 as unlocated, each shape read back from its span", async () => {
    const read = await readPage(PAGE);
    expect(read.warnings.map((w) => [w.key, w.geometry.map((g) => g.shape.type)])).toEqual([
      ["HHI-455-2026", ["Point"]],
      ["HHI-453-2026", ["Point"]],
      ["HHI-450-2026", []],
      ["HHI-444-2026", ["Point"]],
      // `RADIUS 2 MILES FROM POSITION`: a circle of 2 NM round the position before it.
      ["HHI-437-2026", ["Polygon"]],
      ["HHI-436-2026", ["Polygon"]],
      // `PASSAGE BETWEEN GONAR POINT AND MAMAN ISLAND, TWO LIGHTED BUOYS`: two buoys, no line.
      ["HHI-423-2026", ["Point", "Point"]],
      ["HHI-399-2026", ["Point"]],
      ["HHI-393-2026", []],
      ["HHI-384-2026", []]
    ]);
    const reasons = read.warnings
      .filter((w) => w.unlocatedReason !== undefined)
      .map((w) => [w.key, w.unlocatedReason]);
    expect(reasons).toEqual([
      [
        "HHI-455-2026",
        'part of the text was not read as a position: "264,6 / E3042,5 IN" is text next to a position that was not read as one'
      ],
      [
        "HHI-453-2026",
        'part of the text was not read as a position: "616,6 / E3405,5 IN" is text next to a position that was not read as one'
      ],
      ["HHI-450-2026", "the text gives no position"],
      ["HHI-393-2026", "the text gives no position"],
      ["HHI-384-2026", "the text gives no position"]
    ]);
    const unspanned = read.warnings.flatMap((w) =>
      w.geometry.filter((g) => {
        const span = g.provenance === "parsed" ? g.span : undefined;
        const text = (w.text.en ?? "").slice(span?.start ?? 0, span?.end ?? 0).toUpperCase();
        return readPositions(text).positions.length === 0;
      })
    );
    expect(unspanned).toEqual([]);
  });

  test("the page of 2026-06-18 writes its quotation marks by name, and they read", async () => {
    const read = await readPage(JUNE, JUNE_AT);
    expect(warning(read, "HHI-182-2026").text.en).toBe(
      "JUNE 18TH 2026, M/V „PLOVPUT SPLIT“ PERFORMS WORKS IN PASSAGE PRIVLAČKI GAZ.\nWIDE BERTH REQUESTED."
    );
  });

  test("the page of 2026-06-18 is complete: its bulletin 179/2026 lists 10 warnings, all on the page", async () => {
    const read = await readPage(JUNE, JUNE_AT);
    expect([read.outcome, failureOf(read), read.warnings.length]).toEqual(["complete", "", 14]);
    expect(warning(read, "HHI-171-2026").kind).toBe("navarea");
    expect(readBulletin(warning(read, "HHI-179-2026").text.en ?? "")).toEqual(
      [91, 130, 131, 137, 157, 160, 171, 173, 177, 178].map((n) => `HHI-${n}-2026`)
    );
  });

  test("an incomplete read after a complete one keeps every warning in force (invariant 1)", async () => {
    const first = await readPage(PAGE);
    const failed = await readPage(PAGE.replace("Radio Navigational Warnings in force", "Warnings"));
    expect(failed.outcome).toBe("incomplete");
    let state = applyRead(emptyState(), first, HHI_HR);
    state = applyRead(state, failed, HHI_HR);
    const inForce = projectAll(state, READ_AT).filter((w) => w.state.status === "inForce");
    expect(inForce).toHaveLength(10);
  });
});

describe("HHI adapter failures: nothing is withdrawn", () => {
  test("a copy of the page from before the warnings held withdraws none of them", async () => {
    // Before the page's time was looked at, this copy withdrew the six newest warnings.
    let state = applyRead(emptyState(), await readPage(PAGE), HHI_HR);
    const older = [455, 453, 450, 444, 437, 436]
      .reduce(withoutRow, PAGE)
      .replace("11. 12. 2026. 15:07", "20. 11. 2026. 09:00");
    const read = await readPage(older);
    expect([failureOf(read), read.warnings.length]).toEqual([
      "completenessMarker: the HHI page: the page is as of 2026-11-20T09:00:00.000Z, more than 168 h before the read",
      4
    ]);
    state = applyRead(state, read, HHI_HR);
    const inForce = projectAll(state, READ_AT).filter((w) => w.state.status === "inForce");
    expect(inForce).toHaveLength(10);
  });

  test.each([
    [
      "HTTP 503",
      () => Promise.resolve(new Response("busy", { status: 503 })),
      "httpStatus: HTTP 503 from the HHI page"
    ],
    [
      "a network error",
      () => Promise.reject(new TypeError("fetch failed")),
      "network: the HHI page: fetch failed"
    ]
  ])("%s", async (_name, answer, detail) => {
    const read = await readPage(answer);
    expect([read.outcome, failureOf(read), read.warnings]).toEqual(["incomplete", detail, []]);
  });

  test("a body cut short anywhere in the table", async () => {
    const table = PAGE.indexOf('<table class="c-table">');
    const end = PAGE.indexOf("</table>");
    const cuts = [table + 10, Math.floor((table + end) / 2), end + 2];
    const outcomes = await Promise.all(cuts.map((n) => readPage(PAGE.slice(0, n))));
    expect(outcomes.map((r) => [r.outcome, failureOf(r), r.warnings.length])).toEqual(
      cuts.map(() => [
        "incomplete",
        "completenessMarker: the HHI page: the table of warnings is missing or does not end",
        0
      ])
    );
  });

  test("a page cut off after its table keeps every warning, and a first read adds them", async () => {
    const end = PAGE.indexOf("</table>") + "</table>".length;
    const cuts = [end, end + 200, PAGE.length - 10];
    const outcomes = await Promise.all(cuts.map((n) => readPage(PAGE.slice(0, n))));
    expect(outcomes.map((r) => [r.outcome, failureOf(r), r.warnings.length])).toEqual(
      cuts.map(() => [
        "incomplete",
        "completenessMarker: the HHI page: the page does not end after the table of warnings",
        10
      ])
    );
    const first = outcomes[0];
    const state = first === undefined ? emptyState() : applyRead(emptyState(), first, HHI_HR);
    const inForce = projectAll(state, READ_AT).filter((w) => w.state.status === "inForce");
    expect(inForce).toHaveLength(10);
  });

  test.each([
    ["no heading", (p: string) => p.replace("Radio Navigational Warnings in force", "Warnings")],
    [
      "a heading that is no date",
      (p: string) => p.replace("11. 12. 2026. 15:07 LT", "31. 11. 2026. 15:07 LT")
    ],
    ["a heading with no time", (p: string) => p.replace("11. 12. 2026. 15:07 LT", "11. 12. 2026.")]
  ])("%s", async (_name, change) => {
    const read = await readPage(change(PAGE));
    expect([read.outcome, failureOf(read), read.warnings.length]).toEqual([
      "incomplete",
      "completenessMarker: the HHI page: the page has no 'in force' heading with a time that reads",
      10
    ]);
  });

  test("a table whose header row changed or is gone still gives its warnings", async () => {
    const header = PAGE.slice(
      PAGE.indexOf('<tr class="c-table__header">'),
      PAGE.indexOf("</tr>", PAGE.indexOf('<tr class="c-table__header">')) + "</tr>".length
    );
    const pages = [
      PAGE.replace('<th class="c-table__col-id">Issue</th>', ""),
      PAGE.replace(header, "")
    ];
    const outcomes = await Promise.all(pages.map(readPage));
    expect(outcomes.map((r) => [r.outcome, failureOf(r), r.warnings.length])).toEqual(
      pages.map(() => [
        "incomplete",
        "completenessMarker: the HHI page: the table has no header row",
        10
      ])
    );
  });

  test("a second warning table, closed or not, or a table in the table, gives no warnings", async () => {
    // `slices` takes only tables that close; a row moved to a second table must not read as
    // gone from the list.
    const moved = withoutRow(PAGE, 455);
    const second = (close: string): string =>
      moved.replace("</html>", `<table class="c-table">${rowOf(PAGE, 455)}${close}\n</html>`);
    const pages = [
      second(""),
      second("</table>"),
      PAGE.replace(
        '<tr class="c-table__row">',
        '<table class="c-note"><tr><td>x</td></tr></table><tr class="c-table__row">'
      )
    ];
    const first = applyRead(emptyState(), await readPage(PAGE), HHI_HR);
    const outcomes = await Promise.all(pages.map(readPage));
    expect(outcomes.map((r) => [r.outcome, failureOf(r), r.warnings.length])).toEqual(
      pages.map(() => [
        "incomplete",
        "completenessMarker: the HHI page: the table of warnings is not the only one",
        0
      ])
    );
    const after = outcomes.reduce((state, r) => applyRead(state, r, HHI_HR), first);
    const inForce = projectAll(after, READ_AT).filter((w) => w.state.status === "inForce");
    expect(inForce).toHaveLength(10);
  });

  test("an empty table is not read as no warnings", async () => {
    const empty = DECEMBER.reduce((page, n) => withoutRow(page, n), PAGE);
    const read = await readPage(empty);
    expect([read.outcome, failureOf(read)]).toEqual([
      "incomplete",
      "completenessMarker: the HHI page: the table lists no warning, and no empty list has been seen"
    ]);
  });

  test("rows that do not read, a warning listed twice, markup that is not a row", async () => {
    const changes: [string, string, string][] = [
      [
        '<h4 class="o-item-id">453</h4>',
        '<h4 class="o-item-id">45x</h4>',
        "row 1 has no number and year"
      ],
      [
        "Date:</span>10. 12. 2026.",
        "Date:</span>31. 11. 2026.",
        "453/2026 has no category, date or text that reads"
      ],
      [
        '<span class="label">Category:</span>LOCAL</div>',
        '<span class="label">Kind:</span>LOCAL</div>',
        "455/2026 has no category, date or text that reads"
      ],
      [
        '<h4 class="o-item-id">453</h4>',
        '<h4 class="o-item-id">455</h4>',
        "455/2026 is listed twice"
      ],
      [
        '<tr class="c-table__row">',
        '<tr class="c-table__row c-new">',
        "row 0 is not a warning row"
      ],
      ["  </table>", "<tr><td>Service notice</td></tr>\n  </table>", "row 10 is not a warning row"],
      [
        "  </table>",
        "<p>Service notice</p>\n  </table>",
        "the table holds markup that is not a row"
      ]
    ];
    const results = await Promise.all(
      changes.map(([from, to]) => readPage(PAGE.replace(from, to)))
    );
    expect(results.map(failureOf)).toEqual(
      changes.map(
        ([, , why]) => `unmappedItems: the HHI page: 1 items not understood, first: ${why}`
      )
    );
  });

  test("a warning of the bulletin missing from the page", async () => {
    const read = await readPage(withoutRow(JUNE, 91), JUNE_AT);
    expect([read.outcome, failureOf(read), read.warnings.length]).toEqual([
      "incomplete",
      "completenessMarker: the HHI page: HHI-91-2026 is in force by 179/2026 and not on the page",
      13
    ]);
  });

  test("a bulletin whose list does not read", async () => {
    const read = await readPage(JUNE.replace("130/26, 131/26", "130/25, 131/26"), JUNE_AT);
    expect(failureOf(read)).toBe(
      "completenessMarker: the HHI page: the in-force list of 179/2026 could not be read"
    );
  });
});

describe("HHI bulletin grammar", () => {
  test("numbers with or without their year's two digits read back; another year's do not", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2000, max: 2099 }),
        fc.uniqueArray(fc.integer({ min: 1, max: 9999 }), { minLength: 1, maxLength: 30 }),
        fc.boolean(),
        fc.integer({ min: 1, max: 99 }),
        (year, ns, withYear, shift) => {
          const yy = String(year % 100).padStart(2, "0");
          const items = ns.map((n) =>
            withYear ? `${String(n).padStart(3, "0")}/${yy}` : String(n)
          );
          const text = `1. RADIONAVIGATIONAL WARNINGS IN FORCE 180700 UTC JUN 26:\n${year} SERIES: ${items.join(", ")}.\n2. RADIONAVIGATIONAL WARNING 179/26 IS CANCELLED AFTER FIRST BROADCAST.`;
          const other = String((year + shift) % 100).padStart(2, "0");
          const wrong = text.replace(`${items[0] ?? ""},`, `${ns[0] ?? 1}/${other},`);
          const read = [readBulletin(text), ns.length > 1 ? readBulletin(wrong) : undefined];
          expect(read).toEqual([ns.map((n) => `HHI-${n}-${year}`), undefined]);
        }
      )
    );
  });

  test("a bulletin whose last list has no full stop does not read", () => {
    // Its numbers may be cut short; a check of the ones before the cut could pass while a
    // listed warning is missing, and a complete read would withdraw it.
    fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.tuple(
            fc.integer({ min: 2000, max: 2099 }),
            fc.uniqueArray(fc.integer({ min: 1, max: 9999 }), { minLength: 1, maxLength: 30 })
          ),
          { minLength: 1, maxLength: 4, selector: (l) => l[0] }
        ),
        fc.constantFrom("", "\n", "\n2 RADIONAVIGATIONAL WARNING 179/26 IS CANCELLED"),
        (series, after) => {
          const lists = series.map(([y, ns]) => `${y} SERIES: ${ns.join(", ")}`);
          const text =
            "1. RADIONAVIGATIONAL WARNINGS IN FORCE 180700 UTC JUN 26:\n" +
            lists.map((l, i) => (i < lists.length - 1 ? `${l}.` : l)).join("\n") +
            after;
          expect(readBulletin(text)).toBeUndefined();
        }
      )
    );
  });
});

/**
 * `readBulletin` as it was written with a pattern, before its lists were read forward once, and
 * with a list that has no `.` after it giving `undefined`.
 */
function bulletinByPattern(text: string): string[] | undefined {
  const upper = text.toUpperCase();
  const at = upper.search(/RADIONAVIGATIONAL WARNINGS IN FORCE/);
  if (at < 0) {
    return undefined;
  }
  const keys: string[] = [];
  let lists = 0;
  let end = at;
  for (const m of upper.slice(at).matchAll(/\b(\d{4}) SERIES:([^.]*)\./g)) {
    const year = Number(m[1]);
    lists += 1;
    end = at + m.index + m[0].length;
    for (const item of (m[2] ?? "").split(",")) {
      const n = /^\s*(\d{1,4})(?:\/(\d{2}))?\s*$/.exec(item);
      const sameYear = n?.[2] === undefined || Number(n[2]) === year % 100;
      const key =
        n === null || !sameYear
          ? undefined
          : warningKey({ authority: "HHI", number: Number(n[1]), year });
      if (key === undefined) {
        return undefined;
      }
      keys.push(key);
    }
  }
  if (/\b\d{4} SERIES:/.test(upper.slice(end))) {
    return undefined;
  }
  return lists > 0 ? keys : undefined;
}

/**
 * The page is untrusted and read on the server's event loop: four times the text takes about
 * four times as long, never sixteen.
 */
describe("HHI pages are read in time linear in their text", () => {
  test("a bulletin reads as the pattern read it, for any text", () => {
    const piece = fc.constantFrom(
      "RADIONAVIGATIONAL WARNINGS IN FORCE 180700 UTC JUN 26:",
      "2026 SERIES:",
      "2025 SERIES:",
      "12026 SERIES:",
      " 091/26",
      " 130",
      " 7/25",
      "12345",
      ",",
      ".",
      "\n",
      "x"
    );
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 16 }), (pieces) => {
        const text = pieces.join("");
        return JSON.stringify(readBulletin(text)) === JSON.stringify(bulletinByPattern(text));
      }),
      { numRuns: 3000 }
    );
  });

  test("lists that never end search the text once", async () => {
    // Before the fix each `2026 SERIES:` with no `.` after it searched the rest of the text.
    // The lists that end come first, so the time is reading them, not one scan of the rest,
    // which takes a fraction of a millisecond and grows with the caches the text outgrows.
    const texts = new Map(
      [1_000, 4_000].map((n) => [
        n,
        "RADIONAVIGATIONAL WARNINGS IN FORCE 180700 UTC JUN 26: " +
          "2026 SERIES: 91, 130/26.\n".repeat(n) +
          "2026 SERIES: 91, ".repeat(n)
      ])
    );
    expect(readBulletin(texts.get(1_000) ?? "")).toBeUndefined();
    const g = await growth(async (n) => readBulletin(texts.get(n) ?? ""), 1_000, 4_000);
    expect(g).toBeLessThan(8);
  });

  test("a header row of tags that never close is read once", async () => {
    // Before the fix `<[^>]*>` searched the rest of the header again from each `<`.
    const pages = new Map(
      [4_000, 16_000].map((n) => [
        n,
        `<table class="c-table"><tr class="c-table__header">${"<".repeat(n)}</tr></table></html>`
      ])
    );
    expect(readTable(pages.get(4_000) ?? "").broken).toBe("the table has no header row");
    const g = await growth(async (n) => readTable(pages.get(n) ?? ""), 4_000, 16_000);
    expect(g).toBeLessThan(8);
  });
});
