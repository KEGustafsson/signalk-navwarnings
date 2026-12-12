import fc from "fast-check";
import type { SourceRead, WarningObservation } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import { HHI_HR, HHI_PAGE, hhiHr, inForceStamp, readBulletin } from "../../src/sources/hhi";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { readPositions } from "../../src/text/position";
import { context, fixture } from "../helpers/make";

/**
 * Against the page read on 2026-12-12 11:08 UTC and the Internet Archive's copy of the page of
 * 2026-06-18, which holds an in-force bulletin; both in fixtures/hhi-hr/.
 */

const READ_AT = Date.parse("2026-12-12T11:08:07Z");
const PAGE = fixture("hhi-hr/2026-12-12/radio-navigational-warnings.html");
const JUNE = fixture("hhi-hr/2026-06-18/radio-navigational-warnings.html");

function answering(body: string | (() => Promise<Response>), urls: string[] = []): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    urls.push(String(input));
    return typeof body === "string" ? new Response(body) : body();
  }) as typeof fetch;
}

async function readPage(body: string | (() => Promise<Response>)): Promise<SourceRead> {
  return hhiHr.read(context(answering(body), READ_AT));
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
    expect(inForceStamp(PAGE)).toBe("11. 12. 2026. 15:07 LT");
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
      ["HHI-423-2026", ["LineString"]],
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

  test("the page of 2026-06-18 is complete: its bulletin 179/2026 lists 10 warnings, all on the page", async () => {
    const read = await readPage(JUNE);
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

  test("a body cut short anywhere in or after the table", async () => {
    const table = PAGE.indexOf('<table class="c-table">');
    const end = PAGE.indexOf("</table>");
    const cuts = [table + 10, Math.floor((table + end) / 2), end + 2, PAGE.length - 10];
    const outcomes = await Promise.all(cuts.map((n) => readPage(PAGE.slice(0, n))));
    expect(outcomes.map((r) => [r.outcome, failureOf(r)])).toEqual(
      cuts.map(() => [
        "incomplete",
        "completenessMarker: the HHI page: the table of warnings is missing or does not end"
      ])
    );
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

  test("a table without its header row", async () => {
    const read = await readPage(PAGE.replace('<th class="c-table__col-id">Issue</th>', ""));
    expect(failureOf(read)).toBe("completenessMarker: the HHI page: the table has no header row");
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
    const read = await readPage(withoutRow(JUNE, 91));
    expect([read.outcome, failureOf(read), read.warnings.length]).toEqual([
      "incomplete",
      "completenessMarker: the HHI page: HHI-91-2026 is in force by 179/2026 and not on the page",
      13
    ]);
  });

  test("a bulletin whose list does not read", async () => {
    const read = await readPage(JUNE.replace("130/26, 131/26", "130/25, 131/26"));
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
});
