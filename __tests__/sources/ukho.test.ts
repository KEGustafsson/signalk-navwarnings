import fc from "fast-check";
import { warningKey } from "../../src/foundation/key";
import type { SourceRead, WarningObservation } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import {
  inForceAtMs,
  readBulletin,
  readReference,
  readUkhoCancels,
  UKHO_PAGE,
  UKHO_RNW,
  ukhoRnw
} from "../../src/sources/ukho";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { readPositions } from "../../src/text/position";
import { growth } from "../helpers/growth";
import { context, fixture } from "../helpers/make";

/** Against the page read on 2026-12-12 11:08 UTC, recorded in fixtures/ukho-rnw/. */

const READ_AT = Date.parse("2026-12-12T11:08:06Z");
const PAGE = fixture("ukho-rnw/2026-12-12/RadioNavigationalWarnings.html");

function answering(body: string | (() => Promise<Response>), urls: string[] = []): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    urls.push(String(input));
    return typeof body === "string" ? new Response(body) : body();
  }) as typeof fetch;
}

async function readPage(body: string | (() => Promise<Response>)): Promise<SourceRead> {
  return ukhoRnw.read(context(answering(body), READ_AT));
}

function warning(read: SourceRead, key: string): WarningObservation {
  const found = read.warnings.find((w) => w.key === key);
  if (found === undefined) {
    throw new Error(`${key} not in the read`);
  }
  return found;
}

/** The two rows of the `index`th warning, summary and details. */
function pairRange(page: string, index: number): [number, number] {
  const at = page.indexOf(`<td id="Id_${index}"`);
  const start = page.lastIndexOf("<tr", at);
  const details = page.indexOf(`<tr id="collapse_${index}"`, at);
  const end = page.indexOf("</tr>", page.indexOf("</pre>", details)) + "</tr>".length;
  return [start, end];
}

function withoutPair(page: string, index: number): string {
  const [start, end] = pairRange(page, index);
  return page.slice(0, start) + page.slice(end);
}

function failureOf(read: SourceRead): string {
  return read.outcome === "incomplete" ? `${read.failure.kind}: ${read.failure.detail}` : "";
}

const WZ = [802, 794, 792, 789, 787, 782, 774, 767, 762, 755, 735, 730, 715, 714, 700];
const NAVAREA = [260, 259, 248, 247, 61];

describe("UKHO adapter on the recorded page", () => {
  test("reads the one page, with its attribution and no stated licence", async () => {
    const urls: string[] = [];
    await ukhoRnw.read(context(answering(PAGE, urls), READ_AT));
    expect(urls).toEqual(["https://msi.admiralty.co.uk/RadioNavigationalWarnings"]);
    expect([UKHO_RNW.id, UKHO_RNW.attribution, UKHO_RNW.licence, UKHO_RNW.licenceUrl]).toEqual([
      "ukho-rnw",
      "UK Hydrographic Office",
      "terms not stated by the service; its pages say © Crown copyright UK Hydrographic Office",
      "https://msi.admiralty.co.uk/RadioNavigationalWarnings/About"
    ]);
  });

  test("is complete with the 5 NAVAREA I and 15 WZ warnings in force, each with text, identifier and link", async () => {
    const read = await readPage(PAGE);
    expect(failureOf(read)).toBe("");
    expect(read.outcome).toBe("complete");
    expect(read.at).toBe(toIso(READ_AT));
    expect(read.warnings.map((w) => w.key).sort()).toEqual(
      [...NAVAREA.map((n) => `NAVAREAI-${n}-2026`), ...WZ.map((n) => `WZ-${n}-2026`)].sort()
    );
    const bad = read.warnings.filter(
      (w) =>
        (w.text.en ?? "") === "" ||
        w.link !== UKHO_PAGE ||
        readReference(w.identifier)?.key !== w.key ||
        w.authority !== (w.kind === "navarea" ? "NAVAREA I" : "WZ") ||
        w.area !== (w.kind === "navarea" ? "NAVAREA 1" : "UK Coastal")
    );
    expect(bad.map((w) => w.key)).toEqual([]);
  });

  test("keeps each text as the page gives it, its line breaks and indentation kept", async () => {
    const read = await readPage(PAGE);
    expect(warning(read, "WZ-794-2026").text.en).toBe(
      "THAMES.\n1. SANDETTIE WEST BUOY 51-15.1N 001-54.5E MISSING.\n2. CANCEL WZ 681/26."
    );
    const rigs = warning(read, "NAVAREAI-259-2026").text.en ?? "";
    expect(
      rigs.startsWith("1. RIGLIST. CORRECT AT 070430 UTC DEC 2026.\n\n    SOUTHERN NORTH SEA")
    ).toBe(true);
  });

  test("dates each warning by its date-time group and reads what it cancels", async () => {
    const read = await readPage(PAGE);
    const pick = (key: string): [string | undefined, readonly string[]] => {
      const w = warning(read, key);
      return [w.issued, w.cancels];
    };
    expect(pick("WZ-802-2026")).toEqual(["2026-12-11T14:09:00.000Z", ["WZ-689-2026"]]);
    expect(pick("NAVAREAI-260-2026")).toEqual(["2026-12-11T10:10:00.000Z", ["NAVAREAI-258-2026"]]);
    expect(pick("NAVAREAI-61-2026")).toEqual(["2026-03-23T16:05:00.000Z", ["NAVAREAI-59-2026"]]);
    expect(pick("WZ-792-2026")).toEqual(["2026-12-08T17:36:00.000Z", []]);
    expect(read.warnings.filter((w) => w.validUntil !== undefined)).toEqual([]);
    expect(inForceAtMs(PAGE)).toBe(Date.parse("2026-12-11T15:34:00Z"));
  });

  test("locates every warning but the bulletin, each shape read back from its span", async () => {
    const read = await readPage(PAGE);
    const shapes = (key: string): string[] => warning(read, key).geometry.map((g) => g.shape.type);
    expect(shapes("WZ-802-2026")).toEqual(["LineString"]);
    expect(shapes("NAVAREAI-247-2026")).toEqual(["Polygon"]);
    expect(shapes("NAVAREAI-248-2026")).toEqual(["Polygon"]);
    expect(shapes("NAVAREAI-61-2026")).toEqual(["Point", "Point"]);
    expect(shapes("NAVAREAI-259-2026")).toHaveLength(41);
    const unlocated = read.warnings
      .filter((w) => w.unlocatedReason !== undefined)
      .map((w) => [w.key, w.geometry.length, w.unlocatedReason]);
    expect(unlocated).toEqual([
      ["NAVAREAI-260-2026", 0, "the text gives no position"],
      [
        "NAVAREAI-259-2026",
        41,
        'the shapes do not show all the text states: "500 METRE SAFETY ZONE" is a distance to keep clear, which is not drawn'
      ],
      [
        "WZ-762-2026",
        2,
        'part of the text was not read as a position: "N1" is text next to a position that was not read as one, and 1 more'
      ]
    ]);
    const unspanned = read.warnings.flatMap((w) =>
      w.geometry.filter((g) => {
        if (g.provenance !== "parsed" || g.span === undefined) {
          return true;
        }
        const text = (w.text.en ?? "").slice(g.span.start, g.span.end).toUpperCase();
        return readPositions(text).positions.length === 0;
      })
    );
    expect(unspanned).toEqual([]);
  });

  test("an incomplete read after a complete one keeps every warning in force (invariant 1)", async () => {
    const first = await readPage(PAGE);
    const failed = await readPage(withoutPair(PAGE, 1));
    expect(failed.outcome).toBe("incomplete");
    let state = applyRead(emptyState(), first, UKHO_RNW);
    state = applyRead(state, failed, UKHO_RNW);
    const inForce = projectAll(state, READ_AT).filter((w) => w.state.status === "inForce");
    expect(inForce).toHaveLength(20);
  });
});

describe("UKHO adapter on the page of 2026-12-17", () => {
  // Stamped "were in force at: 151842 UTC Dec 26".
  const PAGE_17 = fixture("ukho-rnw/2026-12-17/RadioNavigationalWarnings.html");

  test("the rig list of NAVAREA I 262/26 is 41 points, and only its safety zone is named as not drawn", async () => {
    const read = await ukhoRnw.read(
      context(answering(PAGE_17), Date.parse("2026-12-17T09:21:00Z"))
    );
    const rigs = warning(read, "NAVAREAI-262-2026");
    // Before: `"55N" is text next to a position that was not read as one, and 6 more`, and the
    // platform names `49/23-D` (WZ 804/26) and `49/26-CP` (WZ 767/26) the same.
    expect([
      read.outcome,
      rigs.geometry.length,
      rigs.unlocatedReason,
      warning(read, "WZ-804-2026").unlocatedReason,
      warning(read, "WZ-767-2026").unlocatedReason
    ]).toEqual([
      "complete",
      41,
      'the shapes do not show all the text states: "500 METRE SAFETY ZONE" is a distance to keep clear, which is not drawn',
      undefined,
      undefined
    ]);
  });
});

describe("UKHO adapter failures: nothing is withdrawn", () => {
  test.each([
    [
      "HTTP 503",
      () => Promise.resolve(new Response("busy", { status: 503 })),
      "httpStatus: HTTP 503 from the UKHO page"
    ],
    [
      "a network error",
      () => Promise.reject(new TypeError("fetch failed")),
      "network: the UKHO page: fetch failed"
    ]
  ])("%s", async (_name, answer, detail) => {
    const read = await readPage(answer);
    expect([read.outcome, failureOf(read), read.warnings]).toEqual(["incomplete", detail, []]);
  });

  test("a body cut short anywhere in the table", async () => {
    const tbody = PAGE.indexOf("accordionAllwarning");
    const end = PAGE.indexOf("</tbody>");
    const cuts = [tbody + 10, Math.floor((tbody + end) / 2), end - 1];
    const outcomes = await Promise.all(cuts.map((n) => readPage(PAGE.slice(0, n))));
    expect(outcomes.map((r) => [r.outcome, failureOf(r), r.warnings.length])).toEqual(
      cuts.map(() => [
        "incomplete",
        "completenessMarker: the UKHO page: the table of warnings is missing or does not end",
        0
      ])
    );
  });

  test("a page cut off after its table keeps every warning, and a first read adds them", async () => {
    const end = PAGE.indexOf("</tbody>") + "</tbody>".length;
    const cuts = [end, PAGE.indexOf("</table>", end) + "</table>".length, PAGE.length - 20];
    const outcomes = await Promise.all(cuts.map((n) => readPage(PAGE.slice(0, n))));
    expect(outcomes.map((r) => [r.outcome, failureOf(r), r.warnings.length])).toEqual(
      cuts.map(() => [
        "incomplete",
        "completenessMarker: the UKHO page: the page does not end after the table of warnings",
        20
      ])
    );
    const first = applyRead(emptyState(), outcomes[2] ?? (await readPage(PAGE)), UKHO_RNW);
    expect(projectAll(first, READ_AT).length).toBe(20);
  });

  test("a second table body, closed or not, gives no warnings", async () => {
    // Only the first body is read; a pair moved to a second must not read as gone.
    const [start, end] = pairRange(PAGE, 19);
    const moved = withoutPair(PAGE, 19);
    const open =
      '<tbody class="scroll-content scroll-bar accordianTable" id="accordionAllwarning">';
    const pages = ["", "</tbody>"].map((close) =>
      moved.replace("</html>", `${open}${PAGE.slice(start, end)}${close}\n</html>`)
    );
    const outcomes = await Promise.all(pages.map((p) => readPage(p)));
    expect(outcomes.map((r) => [r.outcome, failureOf(r), r.warnings.length])).toEqual(
      pages.map(() => [
        "incomplete",
        "completenessMarker: the UKHO page: the table of warnings is not the only one",
        0
      ])
    );
  });

  test("the table cut to its first 19 warnings loses NAVAREA I 61/26 from the bulletin's list", async () => {
    const read = await readPage(withoutPair(PAGE, 19));
    expect([read.outcome, failureOf(read), read.warnings.length]).toEqual([
      "incomplete",
      "completenessMarker: the UKHO page: NAVAREAI-61-2026 is in force by NAVAREA I 260/26 and not on the page",
      19
    ]);
  });

  test("no in-force bulletin on the page", async () => {
    const page = PAGE.replace(/NAVAREA I WARNINGS IN FORCE AT/g, "NAVAREA I WARNINGS LISTED AT");
    expect(failureOf(await readPage(page))).toBe(
      "completenessMarker: the UKHO page: no NAVAREA I in-force bulletin is on the page"
    );
  });

  test("a bulletin whose list does not read", async () => {
    const page = PAGE.replace("2026 SERIES: 61, 247,", "2026 SERIES: 61, 24X,");
    expect(failureOf(await readPage(page))).toBe(
      "completenessMarker: the UKHO page: the in-force list of NAVAREA I 260/26 could not be read"
    );
  });

  test.each([
    ["no stamp", (p: string) => p.replace("were in force at:", "were listed at:")],
    [
      "a stamp that is no date",
      (p: string) => p.replace("111534 UTC Dec 26</p>", "311534 UTC Nov 26</p>")
    ],
    [
      "a stamp with more after it",
      (p: string) => p.replace("111534 UTC Dec 26</p>", "111534 UTC Dec 260</p>")
    ]
  ])("%s", async (_name, change) => {
    const read = await readPage(change(PAGE));
    expect([read.outcome, failureOf(read)]).toEqual([
      "incomplete",
      "completenessMarker: the UKHO page: the page has no 'in force at' time that reads as a time"
    ]);
  });

  test("a warning missing from the middle breaks the row numbering; the others are still reported", async () => {
    const read = await readPage(withoutPair(PAGE, 2));
    expect([read.outcome, failureOf(read), read.warnings.length]).toEqual([
      "incomplete",
      "unmappedItems: the UKHO page: 17 items not understood, first: row 2 is numbered 3",
      19
    ]);
  });

  test("a row that is no warning, or a missing details row, is one item: the rest are reported", async () => {
    // The rows were taken two by two, so one odd row lost every warning after it.
    const first = PAGE.indexOf("<tr", PAGE.indexOf("accordionAllwarning"));
    const odd = '<tr class="d-none"><td></td></tr>';
    const details = PAGE.indexOf('<tr id="collapse_2"');
    const summary = pairRange(PAGE, 2)[0];
    const pages: [string, string, number][] = [
      [PAGE.slice(0, first) + odd + PAGE.slice(first), "row 0 is not a warning's summary row", 20],
      [
        PAGE.slice(0, summary) + odd + PAGE.slice(summary),
        "row 2 is not a warning's summary row",
        20
      ],
      [
        PAGE.slice(0, details) + PAGE.slice(PAGE.indexOf("</tr>", details) + "</tr>".length),
        "WZ 794/26 has no details row",
        19
      ],
      [PAGE.slice(0, summary) + PAGE.slice(details), "row 2 is not a warning's summary row", 19]
    ];
    const reads = await Promise.all(pages.map(([page]) => readPage(page)));
    expect(reads.map((r) => [failureOf(r), r.warnings.length])).toEqual(
      pages.map(([, why, kept]) => [
        `unmappedItems: the UKHO page: 1 items not understood, first: ${why}`,
        kept
      ])
    );
  });

  test("rows that disagree, a reference that is no UKHO reference, a warning listed twice", async () => {
    const changes: [RegExp, string, string][] = [
      [
        /(id="Details_Reference_0"[^>]*>\s*)WZ 802\/26/,
        "$1WZ 801/26",
        "the details of WZ 802/26 name UK Coastal WZ 801/26"
      ],
      [/WZ 802\/26/g, "WZ 802-26", '"WZ 802-26" is not a UK Coastal reference'],
      [/WZ 794\/26/g, "WZ 802/26", "WZ 802/26 is listed twice"],
      [/NAVAREA I 61\/26/g, "WZ 61/26", '"WZ 61/26" is not a NAVAREA 1 reference']
    ];
    const results = await Promise.all(
      changes.map(([from, to]) => readPage(PAGE.replace(from, to)))
    );
    expect(results.map(failureOf)).toEqual(
      changes.map(
        ([, , why]) => `unmappedItems: the UKHO page: 1 items not understood, first: ${why}`
      )
    );
  });

  test("markup in the table that is not a row", async () => {
    const page = PAGE.replace(
      'id="accordionAllwarning" tabindex="-1">',
      'id="accordionAllwarning" tabindex="-1"><p>Service notice</p>'
    );
    expect(failureOf(await readPage(page))).toBe(
      "unmappedItems: the UKHO page: 1 items not understood, first: the table holds markup that is not a row"
    );
  });
});

describe("UKHO text grammars", () => {
  const years = fc.integer({ min: 2000, max: 2099 });
  const numbers = fc.uniqueArray(fc.integer({ min: 1, max: 9999 }), {
    minLength: 1,
    maxLength: 30
  });

  test("an in-force bulletin's numbers read back as written, in any spacing", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.tuple(years, numbers), {
          minLength: 1,
          maxLength: 4,
          selector: (s) => s[0]
        }),
        fc.constantFrom(", ", ",", " ,\n", ",\n    "),
        (series, sep) => {
          const text =
            "1. NAVAREA I WARNINGS IN FORCE AT 111000 UTC DEC 2026:\n\n" +
            series.map(([y, ns]) => `${y} SERIES: ${ns.join(sep)}.`).join("\n") +
            "\n\nNOTES:\nA. TEXTS (247/26 ONWARD).\n\n2. CANCEL NAVAREA I 258/26.";
          const want = series.flatMap(([y, ns]) => ns.map((n) => `NAVAREAI-${n}-${y}`));
          expect(readBulletin(text)).toEqual(want);
        }
      )
    );
  });

  test("a bulletin whose last list has no full stop does not read", () => {
    // Its numbers may be cut short; a check of the ones before the cut could pass while a
    // listed warning is missing, and a complete read would withdraw it.
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.tuple(years, numbers), {
          minLength: 1,
          maxLength: 4,
          selector: (s) => s[0]
        }),
        fc.constantFrom("", "\n", "\n\nNOTES:\nA. TEXTS (247/26 ONWARD)"),
        (series, after) => {
          const lists = series.map(([y, ns]) => `${y} SERIES: ${ns.join(", ")}`);
          const text =
            "1. NAVAREA I WARNINGS IN FORCE AT 111000 UTC DEC 2026:\n\n" +
            lists.map((l, i) => (i < lists.length - 1 ? `${l}.` : l)).join("\n") +
            after.replace(".", "");
          expect(readBulletin(text)).toBeUndefined();
        }
      )
    );
  });

  test("a cancellation of one or more numbers reads back, never the warning itself", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("WZ", "NAVAREA I"),
        fc.uniqueArray(fc.integer({ min: 1, max: 9999 }), { minLength: 1, maxLength: 5 }),
        fc.integer({ min: 0, max: 99 }),
        fc.constantFrom(", ", " AND ", ", AND ", ",", " & "),
        (authority, ns, yy, sep) => {
          const y = String(yy).padStart(2, "0");
          const text = `THAMES.\n2. CANCEL ${authority} ${ns.map((n) => `${n}/${y}`).join(sep)}.`;
          const own = readReference(`${authority} ${ns[0] ?? 1}/${y}`)?.key;
          if (own === undefined) {
            return;
          }
          const prefix = authority === "WZ" ? "WZ" : "NAVAREAI";
          expect(readUkhoCancels(text, own)).toEqual(
            ns.slice(1).map((n) => `${prefix}-${n}-${2000 + yy}`)
          );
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
  const at = upper.search(/NAVAREA I WARNINGS IN FORCE AT/);
  if (at < 0) {
    return undefined;
  }
  const keys: string[] = [];
  let lists = 0;
  let end = at;
  for (const m of upper.slice(at).matchAll(/\b(\d{4}) SERIES:([^.]*)\./g)) {
    lists += 1;
    end = at + m.index + m[0].length;
    for (const item of (m[2] ?? "").split(/,|\bAND\b/)) {
      const key = /^\s*\d{1,4}\s*$/.test(item)
        ? warningKey({ authority: "NAVAREA I", number: Number(item), year: Number(m[1]) })
        : undefined;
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
describe("UKHO bulletins are read in time linear in their text", () => {
  test("a bulletin reads as the pattern read it, for any text", () => {
    const piece = fc.constantFrom(
      "NAVAREA I WARNINGS IN FORCE AT 111000 UTC DEC 2026:",
      "2026 SERIES:",
      "2025 SERIES:",
      "12026 SERIES:",
      " 61",
      " 247",
      "12345",
      ",",
      " AND ",
      "BAND",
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
    // The lists that end come first, so the time is reading them, not one scan of the rest:
    // a scan alone takes a fraction of a millisecond and grew 9.6 times on a Windows runner,
    // as the text outgrew a cache.
    const texts = new Map(
      [1_000, 4_000].map((n) => [
        n,
        "NAVAREA I WARNINGS IN FORCE AT 111000 UTC DEC 2026: " +
          "2026 SERIES: 61, 247.\n".repeat(n) +
          "2026 SERIES: 61, ".repeat(n)
      ])
    );
    expect(readBulletin(texts.get(1_000) ?? "")).toBeUndefined();
    const g = await growth(async (n) => readBulletin(texts.get(n) ?? ""), 1_000, 4_000);
    expect(g).toBeLessThan(8);
  });
});
