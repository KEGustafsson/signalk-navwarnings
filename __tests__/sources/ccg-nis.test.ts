import fc from "fast-check";
import { shapePositions, type Position } from "../../src/foundation/geometry";
import type { SourceRead, WarningObservation } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import {
  CCG_NAVAREA,
  ccgNavarea,
  headingOf,
  navareaPageUrl,
  readBulletin,
  readRow
} from "../../src/sources/ccg-nis";
import { cancelsOf, withoutCancelsLine } from "../../src/sources/ccg-text";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { plainText } from "../../src/text/plain";
import { readPositions } from "../../src/text/position";
import { locateText } from "../../src/text/warning-text";
import { growth } from "../helpers/growth";
import { context, fixture } from "../helpers/make";

/** Against the two pages of the NAVAREA list read on 2026-12-12 11:10 UTC, in fixtures/ccg-navarea/. */

const READ_AT = Date.UTC(2026, 11, 12, 11, 11);
const PAGE_1 = fixture("ccg-navarea/2026-12-12/search-navareas-page1.html");
const PAGE_2 = fixture("ccg-navarea/2026-12-12/search-navareas-page2.html");

type Answer = string | Response | Error;

/** A fetch that answers page `n` with `pages[n - 1]`, as the service would at `navareaPageUrl(n)`. */
function serving(pages: readonly Answer[], urls: string[] = []): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    urls.push(url);
    const page = Number(/[?&]page=(\d+)/.exec(url)?.[1] ?? 0);
    const answer = pages[page - 1] ?? new Response("not found", { status: 404 });
    if (answer instanceof Error) {
      throw answer;
    }
    return typeof answer === "string" ? new Response(answer) : answer;
  }) as typeof fetch;
}

async function readWith(
  pages: readonly Answer[],
  urls: string[] = [],
  nowMs = READ_AT
): Promise<SourceRead> {
  return ccgNavarea.read(context(serving(pages, urls), nowMs));
}

function warning(read: SourceRead, key: string): WarningObservation {
  const found = read.warnings.find((w) => w.key === key);
  if (found === undefined) {
    throw new Error(`${key} not in the read`);
  }
  return found;
}

/** Every occurrence of `from` in `page` as `to`: each row is written in three views of the page. */
const swap = (page: string, from: string, to: string): string => page.split(from).join(to);

function failure(read: SourceRead): string {
  return read.outcome === "incomplete"
    ? `${read.failure.kind}: ${read.failure.detail}`
    : "complete";
}

const near = (a: Position, b: Position): boolean =>
  Math.abs(a[0] - b[0]) < 0.05 / 60 && Math.abs(a[1] - b[1]) < 0.05 / 60;

describe("Canadian Coast Guard NAVAREA XVII and XVIII on the recorded list", () => {
  test("reads the list's pages at the page's own size, off the network, with its terms", async () => {
    const urls: string[] = [];
    await readWith([PAGE_1, PAGE_2], urls);
    expect(urls).toEqual([
      "https://nis.ccg-gcc.gc.ca/public/rest/messages/en/search-navareas?page=1&maxHits=40",
      "https://nis.ccg-gcc.gc.ca/public/rest/messages/en/search-navareas?page=2&maxHits=40"
    ]);
    expect(urls[0]).toBe(navareaPageUrl(1));
    expect([CCG_NAVAREA.id, CCG_NAVAREA.attribution, CCG_NAVAREA.licenceUrl]).toEqual([
      "ccg-navarea",
      "Canadian Coast Guard",
      "https://www.canada.ca/en/transparency/terms.html"
    ]);
  });

  test("the recorded read is complete: 69 warnings, each with its text, identifier and link", async () => {
    const read = await readWith([PAGE_1, PAGE_2]);
    expect([read.outcome, read.at, read.warnings.length]).toEqual(["complete", toIso(READ_AT), 69]);
    const bad = read.warnings.filter(
      (w) =>
        !/^NAVAREA (XVII|XVIII) \d{1,3}\/20\d\d$/.test(w.identifier) ||
        w.authority !== w.identifier.replace(/ \d+\/\d+$/, "") ||
        w.kind !== "navarea" ||
        (w.text.en ?? "") === "" ||
        !/^https:\/\/nis\.ccg-gcc\.gc\.ca\/public\/rest\/messages\/en\/message\/\d+$/.test(
          w.link
        ) ||
        w.issued === undefined
    );
    expect(bad.map((w) => w.key)).toEqual([]);
    expect(new Set(read.warnings.map((w) => w.key)).size).toBe(69);
    expect(read.warnings.filter((w) => w.authority === "NAVAREA XVII").length).toBe(25);
    const bulletin = warning(read, "NAVAREAXVII-155-2026");
    expect([bulletin.identifier, bulletin.hazard, bulletin.issued, bulletin.cancels]).toEqual([
      "NAVAREA XVII 155/2026",
      "InForce list",
      "2026-12-11T11:30:00.000Z",
      ["NAVAREAXVII-152-2026"]
    ]);
    expect(bulletin.link).toBe("https://nis.ccg-gcc.gc.ca/public/rest/messages/en/message/188009");
    expect(bulletin.text.en?.split("\n").slice(0, 3)).toEqual([
      "1.NAVAREA XVII WARNINGS IN FORCE AT 111130 UTC Dec 26:",
      "2019 SERIES: 92.",
      "2023 SERIES: 53."
    ]);
  });

  test("62 are located from their text and 7 are unlocated with the reason", async () => {
    const read = await readWith([PAGE_1, PAGE_2]);
    const unlocated = read.warnings
      .filter((w) => w.geometry.length === 0)
      .map((w) => [w.key, w.unlocatedReason]);
    const iqaluit =
      "the text gives no position; the page lists a position (63° 43.867'N 068° 32.533'W (Iqaluit)) without its shape";
    expect(unlocated).toEqual([
      ["NAVAREAXVII-155-2026", "the text gives no position"],
      ["NAVAREAXVIII-168-2026", "the text gives no position"],
      ["NAVAREAXVIII-167-2026", iqaluit],
      ["NAVAREAXVII-154-2026", iqaluit],
      ["NAVAREAXVIII-166-2026", iqaluit],
      ["NAVAREAXVII-153-2026", iqaluit],
      [
        "NAVAREAXVIII-114-2026",
        "the text gives no position; the page lists a position (68° 13.158'N 110° 57.312'W) without its shape"
      ]
    ]);
    const located = read.warnings.filter((w) => w.geometry.length > 0);
    expect(located.length).toBe(62);
    expect(located.filter((w) => w.unlocatedReason !== undefined).map((w) => w.key)).toEqual([]);
    // The aid the warning is about stays in its text.
    expect(warning(read, "NAVAREAXVIII-114-2026").text.en).toBe(
      "BEACON PERMANENTLY REMOVED\nAids: Day beacon 10M south of Outpost Island"
    );
  });

  test("no position without the span of text it was read from", async () => {
    const read = await readWith([PAGE_1, PAGE_2]);
    const mismatched: string[] = [];
    let shapes = 0;
    for (const w of read.warnings) {
      for (const g of w.geometry) {
        shapes += 1;
        const span = g.provenance === "parsed" ? g.span : undefined;
        const spanText = span === undefined ? "" : (w.text.en ?? "").slice(span.start, span.end);
        const back = readPositions(plainText(spanText)).positions.map((p) => p.position);
        const shape = shapePositions(g.shape);
        if (
          span?.lang !== "en" ||
          back.length !== shape.length ||
          !back.every((p, i) => near(p, shape[i] ?? [NaN, NaN]))
        ) {
          mismatched.push(`${w.key}: ${JSON.stringify(spanText)}`);
        }
      }
    }
    expect(mismatched).toEqual([]);
    expect(shapes).toBe(102);
  });

  test("Arctic positions, north of 75N and west of 160W, read where the text puts them", async () => {
    const read = await readWith([PAGE_1, PAGE_2]);
    const at = (key: string): [string, readonly number[]][] => {
      const w = warning(read, key);
      return w.geometry.map((g) => [
        g.provenance === "parsed" ? (w.text.en ?? "").slice(g.span.start, g.span.end) : "",
        shapePositions(g.shape)
          .flat()
          .map((v) => Math.round(v * 1e5) / 1e5)
      ]);
    };
    expect(at("NAVAREAXVII-137-2026")).toEqual([["75-05.83N 167-59.91W", [-167.9985, 75.09717]]]);
    expect(at("NAVAREAXVIII-166-2025")[0]).toEqual(["81-05.66N 091-34.85W", [-91.58083, 81.09433]]);
    // Degrees and minutes parted by a space.
    expect(at("NAVAREAXVIII-183-2025")).toEqual([["71 21.06N 096 53.90W", [-96.89833, 71.351]]]);
  });

  test("cancellations from the text and from the page's Cancels line", async () => {
    const read = await readWith([PAGE_1, PAGE_2]);
    // The text names 91 and 92; the page's Cancels line names 92 only.
    expect(warning(read, "NAVAREAXVIII-93-2026").cancels).toEqual([
      "NAVAREAXVIII-91-2026",
      "NAVAREAXVIII-92-2026"
    ]);
    expect(warning(read, "NAVAREAXVII-7-2025").cancels).toEqual(["NAVAREAXVII-51-2019"]);
    expect(read.warnings.filter((w) => w.cancels.length > 0).length).toBe(24);
    // Before: the number after `, AND` was left out.
    expect(
      cancelsOf(
        "CANCEL NAVAREA XVII 1/26, NAVAREA XVII 2/26, AND NAVAREA XVII 3/26.",
        "",
        "NAVAREAXVII-9-2026" as never
      )
    ).toEqual(["NAVAREAXVII-1-2026", "NAVAREAXVII-2-2026", "NAVAREAXVII-3-2026"]);
  });

  test("text outside the paragraphs is the warning's text too", async () => {
    // Only the paragraphs were read: `GMDSS` stands above the first one of four warnings.
    const read = await readWith([PAGE_1, PAGE_2]);
    expect(warning(read, "NAVAREAXVIII-166-2026").text.en).toBe(
      "GMDSS\nNBDP MARITIME SAFETY INFORMATION BROADCAST SERVICES LOCATED AT IQALUIT OFF AIR 152100 UTC DEC 26."
    );
    expect(read.warnings.filter((w) => w.text.en?.startsWith("GMDSS\n")).length).toBe(4);
  });

  /** The description of NAVAREA XVIII 155/2026 as the page writes it: one paragraph. */
  const AT = PAGE_1.indexOf("<p>SHALLOW DEPTHS REPORTED:", PAGE_1.indexOf('id="view-details"'));
  const DEPTHS = PAGE_1.slice(AT, PAGE_1.indexOf("</p>", AT) + "</p>".length);

  test.each([
    [
      "a list between two paragraphs",
      "<p>SHALLOW DEPTHS REPORTED:</p><ul><li>70-37.48N 116-07.57W, 2.7M</li><li>70-31.73N 116-02.35W, 2.9M</li></ul><p>CAUTION ADVISED.</p>",
      "SHALLOW DEPTHS REPORTED:\n- 70-37.48N 116-07.57W, 2.7M\n- 70-31.73N 116-02.35W, 2.9M\n\nCAUTION ADVISED.",
      2
    ],
    [
      "text before the first paragraph",
      "SHALLOW DEPTH REPORTED: 70-37.48N 116-07.57W, 2.7M<p>CAUTION ADVISED.</p>",
      "SHALLOW DEPTH REPORTED: 70-37.48N 116-07.57W, 2.7M\nCAUTION ADVISED.",
      1
    ],
    [
      "a division after the paragraph, and the Cancels line, which is the page's",
      "<p>SHALLOW DEPTH REPORTED:</p><div>70-37.48N 116-07.57W, 2.7M</div><div> Cancels NAVAREA XVIII 154/2026</div>",
      "SHALLOW DEPTH REPORTED:\n70-37.48N 116-07.57W, 2.7M",
      1
    ],
    [
      "divisions and no paragraph",
      "<div>SHALLOW DEPTH REPORTED:</div><div>70-37.48N 116-07.57W, 2.7M</div>",
      "SHALLOW DEPTH REPORTED:\n70-37.48N 116-07.57W, 2.7M",
      1
    ]
  ])("%s: kept, with its positions", async (_name, description, text, shapes) => {
    expect(DEPTHS).toContain("116-10.09W, 3.4M");
    const read = await readWith([swap(PAGE_1, DEPTHS, description), PAGE_2]);
    const w = warning(read, "NAVAREAXVIII-155-2026");
    expect([failure(read), w.text.en, w.geometry.length]).toEqual(["complete", text, shapes]);
  });

  test("an incomplete read withdraws nothing of a complete one", async () => {
    let state = applyRead(emptyState(), await readWith([PAGE_1, PAGE_2]), CCG_NAVAREA);
    const failed = await readWith([PAGE_1, new Response("busy", { status: 503 })]);
    state = applyRead(state, failed, CCG_NAVAREA);
    const inForce = projectAll(state, READ_AT).filter((w) => w.state.status === "inForce");
    expect(inForce.length).toBe(69);
  });
});

describe("Canadian Coast Guard NAVAREA reads that are not the whole list", () => {
  test("a list whose newest item, the weekly bulletin, is over 14 days old is a stale copy", async () => {
    const newest = Date.UTC(2026, 11, 11, 11, 30);
    const twoWeeks = 14 * 86_400_000;
    const kept = await readWith([PAGE_1, PAGE_2], [], newest + twoWeeks);
    const old = await readWith([PAGE_1, PAGE_2], [], newest + twoWeeks + 1);
    expect([failure(kept), failure(old), old.warnings.length]).toEqual([
      "complete",
      "completenessMarker: the NAVAREA list: the newest item is of 2026-12-11T11:30:00.000Z, more than 14 days before the read",
      69
    ]);
  });

  test("an HTTP error on page 2 keeps page 1's warnings and is incomplete", async () => {
    const read = await readWith([PAGE_1, new Response("busy", { status: 503 })]);
    expect([read.outcome, failure(read), read.warnings.length]).toEqual([
      "incomplete",
      "httpStatus: HTTP 503 from the NAVAREA list page 2",
      40
    ]);
  });

  test("a network error is incomplete", async () => {
    const read = await readWith([new Error("socket hang up"), PAGE_2]);
    expect([failure(read), read.warnings.length]).toEqual([
      "network: the NAVAREA list page 1: socket hang up",
      0
    ]);
  });

  test("a stopped read is incomplete", async () => {
    const controller = new AbortController();
    controller.abort();
    const read = await ccgNavarea.read(
      context(serving([PAGE_1, PAGE_2]), READ_AT, controller.signal)
    );
    expect(failure(read)).toBe("stopped: the read of the NAVAREA list page 1 was stopped");
  });

  test("a truncated or garbled page is incomplete", async () => {
    const half = await readWith([PAGE_1, PAGE_2.slice(0, Math.floor(PAGE_2.length / 2))]);
    expect(failure(half)).toBe(
      "completenessMarker: the NAVAREA list page 2: the page states no result count"
    );
    expect(half.warnings.length).toBe(40);
    // Cut inside the Details view, after every result count.
    const inView = PAGE_2.indexOf("</tbody>", PAGE_2.indexOf('id="view-details"')) - 2000;
    const cut = await readWith([PAGE_1, PAGE_2.slice(0, inView)]);
    expect(failure(cut)).toBe(
      "completenessMarker: the NAVAREA list page 2: the page has no Details view"
    );
    // A row dropped from the view while the counts stay.
    const rowAt = PAGE_2.indexOf(
      "<tr>",
      PAGE_2.indexOf("<tbody>", PAGE_2.indexOf('id="view-details"'))
    );
    const dropped = PAGE_2.slice(0, rowAt) + PAGE_2.slice(PAGE_2.indexOf("</tr>", rowAt) + 5);
    const short = await readWith([PAGE_1, dropped]);
    expect([failure(short), short.warnings.length]).toEqual([
      "completenessMarker: the NAVAREA list page 2: the page says results 41 to 69 and holds 28",
      68
    ]);
    const garbled = await readWith(["<html><body>Service unavailable</body></html>", PAGE_2]);
    expect(failure(garbled)).toBe(
      "completenessMarker: the NAVAREA list page 1: the page states no result count"
    );
    const noView = await readWith([swap(PAGE_1, 'id="view-details"', 'id="view-other"'), PAGE_2]);
    expect(failure(noView)).toBe(
      "completenessMarker: the NAVAREA list page 1: the page has no Details view"
    );
  });

  test("a total that changes between pages, or counts that differ on one page, is incomplete", async () => {
    const changed = await readWith([PAGE_1, swap(PAGE_2, "from 69 total", "from 70 total")]);
    // The rows of a page that does not add up are warnings all the same: they are read.
    expect([failure(changed), changed.warnings.length]).toEqual([
      "completenessMarker: the NAVAREA list page 2: it says results 41 to 69 of 70; the list changed while read",
      69
    ]);
    const differ = await readWith([PAGE_1.replace("from 69 total", "from 70 total"), PAGE_2]);
    expect([failure(differ), differ.warnings.length]).toEqual([
      "completenessMarker: the NAVAREA list page 1: the page's result counts differ",
      40
    ]);
    const many = await readWith([swap(PAGE_1, "from 69 total", "from 401 total"), PAGE_2]);
    expect(failure(many)).toBe(
      "completenessMarker: the NAVAREA list page 1: it lists 401, more than 400"
    );
  });

  test("pages that each add up but skip a row between them are incomplete", async () => {
    // Page 1's last row moved to the head of page 2, the counts changed to match each page:
    // 1 to 39 and 41 to 70 hold 39 and 30 rows, and row 40 is in neither range.
    const view = PAGE_1.indexOf('<details id="view-details">');
    const rowAt = PAGE_1.lastIndexOf("<tr>", PAGE_1.indexOf("</tbody>", view));
    const rowEnd = PAGE_1.indexOf("</tr>", rowAt) + "</tr>".length;
    const row = PAGE_1.slice(rowAt, rowEnd);
    const page1 = swap(
      PAGE_1.slice(0, rowAt) + PAGE_1.slice(rowEnd),
      "results 1 to 40, from 69",
      "results 1 to 39, from 69"
    );
    const body2 = PAGE_2.indexOf("<tbody>", PAGE_2.indexOf('<details id="view-details">'));
    const at2 = body2 + "<tbody>".length;
    const page2 = swap(
      PAGE_2.slice(0, at2) + row + PAGE_2.slice(at2),
      "results 41 to 69, from 69",
      "results 41 to 70, from 69"
    );
    const read = await readWith([page1, page2]);
    expect([failure(read), read.warnings.length]).toEqual([
      "completenessMarker: the NAVAREA list page 1: it says results 1 to 39 of 69; the list changed while read",
      39
    ]);
    expect((await readWith([PAGE_1, PAGE_2])).outcome).toBe("complete");
  });

  test("a row listed twice, as when the list moves between pages, is incomplete", async () => {
    // Page 1's last row, NAVAREA XVIII 102/2026, again at the head of page 2 in place of
    // NAVAREA XVII 90/2026, as after a new warning pushed every row one place down.
    const moved = swap(
      swap(PAGE_2, "message/185370", "message/185456"),
      "NAVAREA XVII 90/2026",
      "NAVAREA XVIII 102/2026"
    );
    const read = await readWith([PAGE_1, moved]);
    expect(failure(read)).toBe(
      "completenessMarker: the NAVAREA list: a warning was listed twice; the list changed while read"
    );
  });

  test("a warning the bulletin lists and the read lacks is incomplete, unless a warning read cancels it", async () => {
    const lacking = await readWith([
      swap(PAGE_1, "2019 SERIES: 92.", "2019 SERIES: 92, 93."),
      PAGE_2
    ]);
    expect(failure(lacking)).toBe(
      "completenessMarker: the NAVAREA list: NAVAREAXVII-93-2019 is in force by the NAVAREA XVII bulletin and was not read"
    );
    expect(lacking.warnings.length).toBe(69);
    // NAVAREA XVII 7/2025 cancels 51/2019.
    const cancelled = await readWith([
      swap(PAGE_1, "2019 SERIES: 92.", "2019 SERIES: 51, 92."),
      PAGE_2
    ]);
    expect(cancelled.outcome).toBe("complete");
  });

  test("a warning read that the bulletin lacks is incomplete, unless it is newer than the bulletin", async () => {
    const older = await readWith([swap(PAGE_1, "137, 153, 154, 155.", "137, 154, 155."), PAGE_2]);
    expect(failure(older)).toBe(
      "completenessMarker: the NAVAREA list: NAVAREA XVII 153/2026 is not in the in-force bulletin, which is newer"
    );
    const earlier = swap(
      swap(PAGE_1, "137, 153, 154, 155.", "137, 155."),
      "IN FORCE AT 111130 UTC Dec 26",
      "IN FORCE AT 101700 UTC Dec 26"
    );
    expect((await readWith([earlier, PAGE_2])).outcome).toBe("complete");
  });

  test("a missing or unreadable bulletin is incomplete", async () => {
    const none = await readWith([
      swap(PAGE_1, "NAVAREA XVII WARNINGS IN FORCE AT", "NAVAREA XVII WARNINGS LISTED AT"),
      PAGE_2
    ]);
    expect(failure(none)).toBe(
      "completenessMarker: the NAVAREA list: 0 in-force bulletins of NAVAREA XVII were read, not 1"
    );
    const garbled = await readWith([
      swap(PAGE_1, "2023 SERIES: 53.", "2023 SERIES: 53 AND 54."),
      PAGE_2
    ]);
    expect(failure(garbled)).toBe(
      'unmappedItems: the NAVAREA list: 1 items not understood, first: NAVAREA XVII 155/2026: NAVAREA XVII in-force bulletin: "2023 SERIES: 53 AND 54." is not a series line'
    );
    // The bulletin that does not read is still a warning in force, with its text.
    expect(garbled.warnings.length).toBe(69);
  });

  test("a row that does not read is not mapped, and the read is incomplete", async () => {
    const row =
      '<tr><td class="h5"><a href="/public/rest/messages/en/message/1">NAVAREA XIX 50/2026<br></a></td><td>2026-07-07 15:13 UTC</td><td>T</td><td>A</td><td></td><td><p>TEXT</p></td></tr>';
    expect(readRow(row, CCG_NAVAREA.serviceArea, READ_AT)).toBe(
      '"NAVAREA XIX 50/2026" is not a NAVAREA XVII or XVIII warning'
    );
    expect(readRow("<td>one</td>", CCG_NAVAREA.serviceArea, READ_AT)).toBe("a row of 1 cells");
    const empty = row.replace("XIX", "XVIII").replace("<p>TEXT</p>", "");
    expect(readRow(empty, CCG_NAVAREA.serviceArea, READ_AT)).toBe(
      "NAVAREA XVIII 50/2026: the warning has no text"
    );
    const twice = await readWith([
      PAGE_1,
      swap(PAGE_2, "NAVAREA XVIII 50/2026", "NAVAREA XIX 50/2026")
    ]);
    expect(failure(twice)).toBe(
      'unmappedItems: the NAVAREA list: 1 items not understood, first: "NAVAREA XIX 50/2026" is not a NAVAREA XVII or XVIII warning'
    );
    expect(twice.warnings.length).toBe(68);
  });
});

describe("Canadian Coast Guard NAVAREA grammar", () => {
  const navarea = fc.constantFrom("XVII", "XVIII");
  const series = fc.dictionary(
    fc.integer({ min: 2000, max: 2099 }).map(String),
    fc.uniqueArray(fc.integer({ min: 1, max: 999 }), { minLength: 1, maxLength: 30 }),
    { minKeys: 1, maxKeys: 6 }
  );

  test("a bulletin reads back as exactly the numbers it lists", () => {
    const wrong: string[] = [];
    fc.assert(
      fc.property(navarea, series, (area, lists) => {
        const lines = Object.entries(lists).map(([y, ns]) => `${y} SERIES: ${ns.join(", ")}.`);
        const text = `1.NAVAREA ${area} WARNINGS IN FORCE AT 111130 UTC Dec 26:\n${lines.join("\n")}\nNOTES:\nA. X.`;
        const b = readBulletin(text);
        const expected = Object.entries(lists)
          .flatMap(([y, ns]) => ns.map((n) => `NAVAREA${area}-${n}-${y}`))
          .sort();
        const got = typeof b === "object" ? [...b.inForce].sort() : [];
        if (
          typeof b !== "object" ||
          b.navarea !== area ||
          JSON.stringify(got) !== JSON.stringify(expected)
        ) {
          wrong.push(text);
        }
        // One damaged number makes the bulletin unreadable, never shorter.
        const damaged = readBulletin(text.replace(/SERIES: (\d)/, "SERIES: O$1"));
        if (typeof damaged !== "string") {
          wrong.push(`damaged: ${text}`);
        }
      }),
      { numRuns: 300 }
    );
    expect(wrong).toEqual([]);
  });

  test("Arctic positions in the notation of these warnings read back to 0.05 minutes", () => {
    const wrong: string[] = [];
    const minutes = fc.integer({ min: 0, max: 5999 });
    fc.assert(
      fc.property(
        fc.integer({ min: 50, max: 89 }),
        minutes,
        fc.integer({ min: 30, max: 179 }),
        minutes,
        fc.constantFrom("-", " "),
        (latD, latM, lonD, lonM, sep) => {
          const mm = (m: number): string => (m / 100).toFixed(2).padStart(5, "0");
          const written = `${latD}${sep}${mm(latM)}N ${String(lonD).padStart(3, "0")}${sep}${mm(lonM)}W`;
          const text = `SUBSURFACE SCIENTIFIC MOORING DEPLOYED, ${written}, WATER DEPTH 170M.`;
          const got = locateText(text, "en", CCG_NAVAREA.serviceArea).geometry;
          const expected: Position = [-(lonD + lonM / 6000), latD + latM / 6000];
          const g = got[0];
          if (
            got.length !== 1 ||
            g?.shape.type !== "Point" ||
            !near(g.shape.coordinates, expected) ||
            g.provenance !== "parsed" ||
            text.slice(g.span.start, g.span.end) !== written
          ) {
            wrong.push(text);
          }
        }
      ),
      { numRuns: 500 }
    );
    expect(wrong).toEqual([]);
  });
});

/**
 * The pages are untrusted and read on the server's event loop: four times the text takes about
 * four times as long, never sixteen. Each reader gives what the pattern it replaced gave.
 */
describe("Canadian Coast Guard pages are read in time linear in their text", () => {
  const HEAD = /NAVAREA (XVIII|XVII) WARNINGS IN FORCE AT ([^:\n]*):\n([\s\S]*?)\nNOTES:/;
  const CANCELS_DIV =
    /<div(?:\s[^<>]*)?>\s*Cancels\s+(?!\s|<div|<\/div>)(?:(?!<div|<\/div>)[\s\S])*<\/div>/g;

  test("a bulletin heading reads as the pattern read it, for any text", () => {
    const piece = fc.constantFrom(
      "NAVAREA XVII WARNINGS IN FORCE AT ",
      "NAVAREA XVIII WARNINGS IN FORCE AT ",
      "111130 UTC DEC 26",
      ":",
      "\n",
      "NOTES:",
      "2026 SERIES: 84.",
      "x"
    );
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 16 }), (pieces) => {
        const text = pieces.join("");
        const m = HEAD.exec(text);
        const want = m === null ? undefined : [m[0], m[1], m[2], m[3]];
        return JSON.stringify(headingOf(text)) === JSON.stringify(want);
      }),
      { numRuns: 3000 }
    );
  });

  test("the Cancels line alone is taken out, as a pattern takes it, for any text", () => {
    const piece = fc.constantFrom(
      "<div>",
      "<div ",
      "<divx>",
      "<div class=x>",
      "Cancels ",
      "Cancels x",
      "</div>",
      "<div\n",
      "a",
      " ",
      ">",
      "< "
    );
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 16 }), (pieces) => {
        const html = pieces.join("");
        return withoutCancelsLine(html) === html.replace(CANCELS_DIV, "");
      }),
      { numRuns: 3000 }
    );
  });

  // Each text starts with as many pieces that end at once, so the time is reading them and
  // not one scan of the rest, which takes a fraction of a millisecond and grows with the
  // caches the text outgrows.
  const QUICK = "NAVAREA XVII WARNINGS IN FORCE AT 1: X\n";

  test.each([
    [
      "headings with no NOTES after them",
      "NAVAREA XVII WARNINGS IN FORCE AT 111130 UTC DEC 26:\n2026 SERIES: 84.\n",
      ""
    ],
    ["headings with no colon on their line", "NAVAREA XVII WARNINGS IN FORCE AT ", ""],
    // A colon at the very end: each line ends first, and the colon lies far on.
    [
      "headings whose line ends before a colon far on",
      "NAVAREA XVII WARNINGS IN FORCE AT x\n",
      ":"
    ],
    // A line end at the very end: each colon comes first, and the line end lies far on.
    ["headings with a colon and a line end far on", "NAVAREA XVII WARNINGS IN FORCE AT x: ", "\n"]
  ])("%s search the text once", async (_name, heading, tail) => {
    // Before the fix each heading searched the rest of the text again.
    const texts = new Map(
      [1_000, 4_000].map((n) => [n, QUICK.repeat(n) + heading.repeat(n) + tail])
    );
    expect(headingOf(texts.get(1_000) ?? "")).toBeUndefined();
    const g = await growth(async (n) => headingOf(texts.get(n) ?? ""), 1_000, 4_000);
    expect(g).toBeLessThan(8);
  });

  test("divisions that never close are passed once", async () => {
    // Each `<div` with no `</div>` after it would search the rest of the text again, and so
    // would each of a run of `<div>`s that one `</div>` far on closes.
    for (const tail of ["", "x</div>"]) {
      const texts = new Map(
        [1_000, 4_000].map((n) => [
          n,
          "<div>Cancels a</div>b".repeat(n) + "<div>".repeat(n) + "y".repeat(n) + tail
        ])
      );
      expect(withoutCancelsLine(texts.get(1_000) ?? "")).toBe(
        "b".repeat(1_000) + "<div>".repeat(1_000) + "y".repeat(1_000) + tail
      );
      const g = await growth(async (n) => withoutCancelsLine(texts.get(n) ?? ""), 1_000, 4_000);
      expect([tail, g < 8]).toEqual([tail, true]);
    }
  });
});
