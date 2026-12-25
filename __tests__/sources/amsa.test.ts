import fc from "fast-check";
import { shapePositions, type Position } from "../../src/foundation/geometry";
import { warningKey } from "../../src/foundation/key";
import type { SourceRead, WarningObservation } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import {
  AMSA,
  AMSA_PAGE,
  AREA_HEADING,
  amsa,
  mapMessage,
  readAmsaCancellations,
  readIssueTime,
  readPage,
  type PageMessage
} from "../../src/sources/amsa";
import { plainText } from "../../src/text/plain";
import { readBoxes } from "../../src/text/box";
import { readPositions } from "../../src/text/position";
import { growth } from "../helpers/growth";
import { context, fixture } from "../helpers/make";

/** Against the page read on 2026-12-12 11:07 UTC, recorded in fixtures/amsa/2026-12-12/. */

const READ_AT = Date.UTC(2026, 11, 12, 11, 8);
const PAGE = fixture("amsa/2026-12-12/Home.html");
const MINUTE = 1 / 60;

function answering(
  body: string | (() => Promise<Response>),
  calls: { url: string; init?: RequestInit }[] = []
): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    calls.push({ url: String(input), ...(init === undefined ? {} : { init }) });
    return typeof body === "string" ? new Response(body) : body();
  }) as typeof fetch;
}

async function readFrom(body: string | (() => Promise<Response>)): Promise<SourceRead> {
  return amsa.read(context(answering(body), READ_AT));
}

function warning(read: SourceRead, key: string): WarningObservation {
  const found = read.warnings.find((w) => w.key === key);
  if (found === undefined) {
    throw new Error(`${key} not in the read`);
  }
  return found;
}

/** `page` with `from` replaced by `to`, failing the test when `from` is not in it once. */
function edit(page: string, from: string, to: string): string {
  const at = page.indexOf(from);
  if (at < 0 || page.indexOf(from, at + 1) >= 0) {
    throw new Error(`"${from}" is not in the page once`);
  }
  return page.slice(0, at) + to + page.slice(at + from.length);
}

/** The message whose identifier line is `identifier`, as the page writes it with its break. */
function messageOf(page: string, identifier: string): string {
  const at = page.indexOf(`<br />${identifier}<br />`);
  const start = page.lastIndexOf("<br />SECURITE<br />", at);
  const end = page.indexOf("NNNN", at) + "NNNN".length;
  return page.slice(start, end);
}

const same = (a: Position, b: Position): boolean =>
  Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;

describe("AMSA adapter on the recorded page", () => {
  test("is one source, off by default like every source, with its page and attribution", async () => {
    expect([AMSA.id, AMSA.licence, AMSA.licenceUrl]).toEqual([
      "amsa",
      "terms not read: the copyright page refused automated reads",
      "https://www.amsa.gov.au/copyright"
    ]);
    const calls: { url: string; init?: RequestInit }[] = [];
    await amsa.read(context(answering(PAGE, calls), READ_AT));
    // A plain GET: no method, no body, no headers of its own.
    expect(calls.map((c) => [c.url, c.init?.method, c.init?.body, c.init?.headers])).toEqual([
      [AMSA_PAGE, undefined, undefined, undefined]
    ]);
  });

  test("a complete read of 20 warnings, each with its text, identifier, authority and link", async () => {
    const read = await readFrom(PAGE);
    expect([read.outcome, read.at, read.warnings.length]).toEqual(["complete", toIso(READ_AT), 20]);
    expect(read.warnings.map((w) => w.identifier)).toEqual([
      "SEA SAFETY MESSAGE 038/26",
      ...[126, 129, 130, 133, 134].map((n) => `NAVAREA X ${n}/26`),
      ...[389, 364, 387, 390, 351, 120, 267, 347, 352, 369, 384, 386, 371, 372].map(
        (n) => `AUSCOAST WARNING ${n}/26`
      )
    ]);
    const kept = read.warnings.every(
      (w) =>
        w.link === AMSA_PAGE &&
        (w.text.en ?? "").startsWith("SECURITE\nFM ") &&
        (w.text.en ?? "").endsWith("\nNNNN") &&
        (w.text.en ?? "").split("\n")[2] === w.identifier &&
        PAGE.includes((w.text.en ?? "").split("\n").join("<br />"))
    );
    expect(kept).toBe(true);
    expect(
      read.warnings
        .map((w) => [w.authority, w.kind, w.area])
        .filter((_, i) => [0, 1, 6].includes(i))
    ).toEqual([
      ["SEA SAFETY MESSAGE", "other", "Safety Messages"],
      ["NAVAREA X", "navarea", "NAVAREA X"],
      ["AUSCOAST WARNING", "coastal", "AUSCOAST area C"]
    ]);
    expect(read.warnings.map((w) => w.key).slice(0, 3)).toEqual([
      "SEASAFETYMESSAGE-38-2026",
      "NAVAREAX-126-2026",
      "NAVAREAX-129-2026"
    ]);
  });

  test("issue times from the FM line, end times from CANCEL THIS MSG, all UTC", async () => {
    const read = await readFrom(PAGE);
    const times = (key: string): [string | undefined, string | undefined] => {
      const w = warning(read, key);
      return [w.issued, w.validUntil];
    };
    expect([
      times("NAVAREAX-129-2026"),
      times("NAVAREAX-133-2026"),
      times("AUSCOASTWARNING-389-2026"),
      times("AUSCOASTWARNING-120-2026")
    ]).toEqual([
      ["2026-11-27T06:33:00.000Z", undefined],
      ["2026-12-10T00:01:00.000Z", "2026-12-17T00:00:00.000Z"],
      ["2026-12-06T23:01:00.000Z", "2026-12-14T00:30:00.000Z"],
      ["2026-03-29T16:51:00.000Z", undefined]
    ]);
    expect(read.warnings.filter((w) => w.issued === undefined || w.cancels.length > 0)).toEqual([]);
  });

  test("southern and eastern positions: located, or unlocated with the reason", async () => {
    const read = await readFrom(PAGE);
    const shapes = Object.fromEntries(
      read.warnings.map((w) => [w.key, w.geometry.map((g) => g.shape.type).join(",")])
    );
    expect(shapes).toEqual({
      "SEASAFETYMESSAGE-38-2026": "Point",
      "NAVAREAX-126-2026": "",
      // `12-24.93` S`: the text layer reads the grave accent as a minute mark (plan §5).
      "NAVAREAX-129-2026": "LineString",
      "NAVAREAX-130-2026": "Point",
      "NAVAREAX-133-2026": "",
      "NAVAREAX-134-2026": "Polygon",
      "AUSCOASTWARNING-389-2026": "Polygon",
      "AUSCOASTWARNING-364-2026": "Point",
      "AUSCOASTWARNING-387-2026": "Polygon",
      "AUSCOASTWARNING-390-2026": "",
      "AUSCOASTWARNING-351-2026": "Point",
      "AUSCOASTWARNING-120-2026": "Polygon",
      "AUSCOASTWARNING-267-2026": "Point",
      "AUSCOASTWARNING-347-2026": "Point,Point",
      "AUSCOASTWARNING-352-2026": "Polygon",
      "AUSCOASTWARNING-369-2026": "Polygon",
      "AUSCOASTWARNING-384-2026": "Point",
      "AUSCOASTWARNING-386-2026": "Point",
      "AUSCOASTWARNING-371-2026": "Polygon",
      "AUSCOASTWARNING-372-2026": "LineString"
    });
    // `GHOST NET SIGHTED IN POSITION 11-18.67S 130-45.00E`.
    const ghostNet = warning(read, "SEASAFETYMESSAGE-38-2026").geometry[0]?.shape;
    expect(ghostNet?.type === "Point" && ghostNet.coordinates).toEqual([
      130 + 45 * MINUTE,
      -(11 + 18.67 * MINUTE)
    ]);
    // `D. 36-47.50 S 15149.00 E`: a longitude without its dash.
    const exercise = warning(read, "AUSCOASTWARNING-389-2026").geometry[0]?.shape;
    expect(
      exercise !== undefined &&
        shapePositions(exercise).some((p) => same(p, [151 + 49 * MINUTE, -(36 + 47.5 * MINUTE)]))
    ).toBe(true);
    // The box form `BOUNDED BY <lat> TO <lat> AND <lon> TO <lon>` is a rectangle (plan §5); the
    // clearance asked round a site is named as not drawn.
    expect(
      read.warnings
        .filter((w) => w.unlocatedReason !== undefined)
        .map((w) => [w.key, w.unlocatedReason])
    ).toEqual([
      ["NAVAREAX-126-2026", "the text gives no position"],
      [
        "NAVAREAX-129-2026",
        'the shapes do not show all the text states: "2.0NM CLEARANCE" is a distance to keep clear, which is not drawn'
      ],
      ["NAVAREAX-133-2026", "the text gives no position"],
      [
        "AUSCOASTWARNING-364-2026",
        'the shapes do not show all the text states: "2.5 NM CLEARANCE" is a distance to keep clear, which is not drawn'
      ],
      [
        "AUSCOASTWARNING-387-2026",
        'the shapes do not show all the text states: "1.0NM CLEARANCE" is a distance to keep clear, which is not drawn'
      ],
      ["AUSCOASTWARNING-390-2026", "the text gives no position"],
      [
        "AUSCOASTWARNING-120-2026",
        'the shapes do not show all the text states: "2.5NM CLEARANCE" is a distance to keep clear, which is not drawn'
      ],
      [
        "AUSCOASTWARNING-267-2026",
        'part of the text was not read as a position: "FCS/995031119 IN" is text next to a position that was not read as one; the shapes do not show all the text states: "2.5 NM CLEARANCE" is a distance to keep clear, which is not drawn'
      ],
      [
        "AUSCOASTWARNING-347-2026",
        'the shapes do not show all the text states: "500M CLEARANCE" is a distance to keep clear, which is not drawn'
      ],
      [
        "AUSCOASTWARNING-352-2026",
        'the shapes do not show all the text states: "1.0NM CLEARANCE" is a distance to keep clear, which is not drawn'
      ],
      [
        "AUSCOASTWARNING-369-2026",
        'the shapes do not show all the text states: "1.0NM CLEARANCE" is a distance to keep clear, which is not drawn'
      ],
      [
        "AUSCOASTWARNING-384-2026",
        'the shapes do not show all the text states: "5.0NM CLEARANCE" is a distance to keep clear, which is not drawn'
      ],
      [
        "AUSCOASTWARNING-386-2026",
        'the shapes do not show all the text states: "1.0NM CLEARANCE" is a distance to keep clear, which is not drawn'
      ],
      [
        "AUSCOASTWARNING-371-2026",
        'the shapes do not show all the text states: "1.0NM CLEARANCE" is a distance to keep clear, which is not drawn'
      ],
      [
        "AUSCOASTWARNING-372-2026",
        'the shapes do not show all the text states: "5NM EITHER SIDE OF CENTRE LINE" is a width that is not drawn, and 1 more'
      ]
    ]);
  });

  test("no position without the span of text it was read from", async () => {
    const read = await readFrom(PAGE);
    const mismatched: string[] = [];
    let shapes = 0;
    for (const w of read.warnings) {
      for (const g of w.geometry) {
        shapes += 1;
        if (g.provenance !== "parsed") {
          mismatched.push(`${w.key}: not parsed`);
          continue;
        }
        const spanText = (w.text[g.span.lang] ?? "").slice(g.span.start, g.span.end);
        const plain = plainText(spanText);
        const boxes = readBoxes(plain);
        const read =
          boxes.length === 1
            ? shapePositions(boxes[0]?.shape ?? g.shape).slice(0, -1)
            : readPositions(plain).positions.map((p) => p.position);
        const positions = shapePositions(g.shape);
        const corners =
          g.shape.type === "Polygon" ? positions.slice(0, positions.length - 1) : positions;
        const agrees =
          read.length === corners.length && read.every((p, i) => same(p, corners[i] ?? [0, 0]));
        if (!agrees) {
          mismatched.push(`${w.key}: ${JSON.stringify(spanText)}`);
        }
      }
    }
    expect([mismatched, shapes]).toEqual([[], 18]);
  });
});

/** The page read on 2026-12-14 01:39 UTC, recorded in fixtures/amsa/2026-12-14/. */
describe("AMSA adapter on the page of 2026-12-14", () => {
  const READ_AT_14 = Date.UTC(2026, 11, 14, 1, 40);
  const PAGE_14 = fixture("amsa/2026-12-14/Home.html");
  const read14 = (page: string): Promise<SourceRead> =>
    amsa.read(context(answering(page), READ_AT_14));

  test("a message ending NNNNNNNN is whole, and its text keeps the end as written", async () => {
    const read = await read14(PAGE_14);
    expect([read.outcome, read.warnings.length]).toEqual(["complete", 21]);
    const t135 = warning(read, "NAVAREAX-135-2026").text.en ?? "";
    expect([t135.split("\n").at(-1), t135.split("\n").at(-2)]).toEqual([
      "NNNNNNNN",
      "20 TO 22 DEC 2026 AND 04 TO 07 JAN 2027."
    ]);
  });

  test("any run of four or more N ends a message; a message with more after its end does not read", async () => {
    const end = "20 TO 22 DEC 2026 AND 04 TO 07 JAN 2027.<br />NNNNNNNN";
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 4, max: 16 }), async (n) => {
        const read = await read14(
          edit(PAGE_14, end, `20 TO 22 DEC 2026 AND 04 TO 07 JAN 2027.<br />${"N".repeat(n)}`)
        );
        const text = warning(read, "NAVAREAX-135-2026").text.en ?? "";
        return read.outcome === "complete" && text.endsWith(`\n${"N".repeat(n)}`);
      }),
      { numRuns: 13 }
    );
    const after = await read14(
      edit(PAGE_14, end, "20 TO 22 DEC 2026 AND 04 TO 07 JAN 2027.<br />NNNNX")
    );
    expect(after.outcome === "incomplete" && after.failure.detail).toBe(
      'the AMSA MSI page: "X" in NAVAREA X is not a message'
    );
    expect(after.warnings.length).toBe(21);
  });

  test("space debris areas west of 90°E are located; one read in the wrong hemisphere is not", async () => {
    const read = await read14(PAGE_14);
    const west = (key: string): number =>
      Math.min(
        ...warning(read, key).geometry.flatMap((g) => shapePositions(g.shape).map((p) => p[0]))
      );
    expect([west("NAVAREAX-135-2026"), west("NAVAREAX-136-2026")]).toEqual([
      70 + 55.71 * MINUTE,
      85 + 1 * MINUTE
    ]);
    expect(
      ["NAVAREAX-135-2026", "NAVAREAX-136-2026"].map(
        (k) => warning(read, k).unlocatedReason ?? "located"
      )
    ).toEqual(["located", "located"]);
    const flipped = await read14(edit(PAGE_14, "27-29.03S 072-07.66E", "27-29.03S 072-07.66W"));
    const w135 = warning(flipped, "NAVAREAX-135-2026");
    expect([w135.geometry.length, w135.unlocatedReason]).toEqual([
      0,
      expect.stringContaining("lies outside the source's service area")
    ]);
  });
});

describe("AMSA adapter on the page of 2026-12-17", () => {
  const PAGE_17 = fixture("amsa/2026-12-17/Home.html");
  const read17 = (body: string): Promise<SourceRead> =>
    amsa.read(context(answering(body), Date.UTC(2026, 11, 17, 9, 15)));
  const message392 = messageOf(PAGE_17, "AUSCOAST WARNING 392/26");

  test("a message listed word for word under two areas is one warning in both, and the read is complete", async () => {
    const read = await read17(PAGE_17);
    const w392 = read.warnings.filter((w) => w.key === "AUSCOASTWARNING-392-2026");
    expect([
      read.outcome,
      read.warnings.length,
      w392.map((w) => [w.area, w.text.en === message392.replace(/<br \/>/g, "\n").trim()])
    ]).toEqual(["complete", 19, [["AUSCOAST area G, AUSCOAST area H", true]]]);
    // Part 1 is its heading and its rule: no sea safety message.
    expect(read.warnings.filter((w) => w.kind === "other")).toEqual([]);
  });

  test("the same key under two areas with two texts makes the read incomplete and keeps the first", async () => {
    const changed = message392.replace("1.0NM CLEARANCE", "2.0NM CLEARANCE");
    const at = PAGE_17.lastIndexOf(message392);
    const read = await read17(
      PAGE_17.slice(0, at) + changed + PAGE_17.slice(at + message392.length)
    );
    const failure = read.outcome === "incomplete" ? read.failure : undefined;
    expect([
      failure?.kind,
      failure?.detail,
      warning(read, "AUSCOASTWARNING-392-2026").text.en?.includes("1.0NM CLEARANCE"),
      read.warnings.length
    ]).toEqual([
      "unmappedItems",
      "the AMSA MSI page: 1 items not understood, first: AUSCOAST WARNING 392/26 is listed twice with two texts",
      true,
      19
    ]);
  });
});

describe("AMSA reads that are not the whole list withdraw nothing", () => {
  const ghostNet = messageOf(PAGE, "SEA SAFETY MESSAGE 038/26");
  const part2 = PAGE.slice(
    PAGE.indexOf("<p>Part 2. NAVAREA X warnings:</p>") +
      "<p>Part 2. NAVAREA X warnings:</p>".length,
    PAGE.indexOf("<hr />", PAGE.indexOf("<p>Part 2."))
  );
  const cases: [string, string, string, string, number][] = [
    [
      "cut off inside Part 3",
      PAGE.slice(0, PAGE.indexOf("<p>AUSCOAST coastal warning - area F")),
      "completenessMarker",
      'Part 3 lists the AUSCOAST areas "ABCDE", not ABCDEFGH, and 1 more',
      11
    ],
    [
      "cut off inside a message",
      PAGE.slice(0, PAGE.indexOf("2.5NM CLEARANCE REQUESTED")),
      "completenessMarker",
      'Part 3 lists the AUSCOAST areas "ABCDEFG", not ABCDEFGH, and 3 more',
      11
    ],
    [
      "a message without its NNNN",
      edit(PAGE, "WIDE BERTH REQUESTED.<br />NNNN", "WIDE BERTH REQUESTED."),
      "completenessMarker",
      '"SECURITE FM JRCC AUSTRALIA 271007Z NOV 26 NAVAREA X 130/26 C..." in NAVAREA X is not a message',
      19
    ],
    [
      "an answer that is not the page",
      "<html><body>Service unavailable</body></html>",
      "completenessMarker",
      "the page has no 'current at' stamp that reads as a time, and 4 more",
      0
    ],
    [
      "no stamp",
      edit(PAGE, "Maritime Safety Information current at", "Maritime Safety Information at"),
      "completenessMarker",
      "the page has no 'current at' stamp that reads as a time",
      20
    ],
    [
      "a stamp that is no time",
      edit(PAGE, "current at 121107 UTC Dec 26", "current at 321107 UTC Dec 26"),
      "completenessMarker",
      "the page has no 'current at' stamp that reads as a time",
      20
    ],
    [
      "a filtered page",
      edit(
        PAGE,
        '<input checked="checked" data-val="true" data-val-required="The SelectAll',
        '<input data-val="true" data-val-required="The SelectAll'
      ),
      "completenessMarker",
      "the page is filtered: 'Select All Valid Australian MSI' is not checked",
      20
    ],
    [
      "a Part 1 under another heading: Parts 2 and 3 are read",
      edit(PAGE, "<p>Part 1. Safety Messages:</p>", "<p>Part 1. Sea Safety Messages:</p>"),
      "completenessMarker",
      "the page has no Part 1",
      19
    ],
    [
      "no Part 2: Parts 1 and 3 are read",
      edit(PAGE, "<p>Part 2. NAVAREA X warnings:</p>", "<p>Part 2.</p>"),
      "completenessMarker",
      "the page has no Part 2 after Part 1",
      15
    ],
    [
      "an AUSCOAST area missing",
      edit(PAGE, "<p>AUSCOAST coastal warning - area E: </p>", ""),
      "completenessMarker",
      'Part 3 lists the AUSCOAST areas "ABCDFGH", not ABCDEFGH',
      20
    ],
    [
      "an area with no message that is not nil",
      edit(PAGE, "area F: nil</p>", "area F: </p>"),
      "completenessMarker",
      "AUSCOAST area F lists no message and is not nil",
      20
    ],
    [
      "a nil area with a message",
      edit(PAGE, "area C: </p>", "area C: nil</p>"),
      "completenessMarker",
      "AUSCOAST area C is nil and lists a message",
      20
    ],
    [
      "a paragraph that is not a message",
      edit(
        PAGE,
        "<p>Part 1. Safety Messages:</p>",
        "<p>Part 1. Safety Messages:</p><p>Not available</p>"
      ),
      "completenessMarker",
      '"Not available" in Safety Messages is not a message',
      20
    ],
    [
      "markup inside a message",
      edit(PAGE, "WIDE BERTH REQUESTED.<br />NNNN", "WIDE BERTH <b>REQUESTED</b>.<br />NNNN"),
      "completenessMarker",
      "a message in NAVAREA X holds markup",
      19
    ],
    [
      "Part 2 without a message",
      edit(PAGE, part2, "\n"),
      "completenessMarker",
      "Part 2 lists no NAVAREA X warning",
      15
    ],
    [
      "an identifier that does not read",
      edit(PAGE, "SEA SAFETY MESSAGE 038/26", "SEA SAFETY NOTICE 038/26"),
      "unmappedItems",
      '1 items not understood, first: "SEA SAFETY NOTICE 038/26" in Safety Messages is not a message identifier',
      19
    ],
    [
      "a NAVAREA X warning in Part 1",
      edit(PAGE, "SEA SAFETY MESSAGE 038/26", "NAVAREA X 138/26"),
      "unmappedItems",
      "1 items not understood, first: NAVAREA X 138/26 is listed under Safety Messages",
      20
    ],
    [
      "a warning listed twice with two texts",
      edit(PAGE, ghostNet, ghostNet + "<br/>" + ghostNet.replace("GHOST NET", "GHOST NETS")),
      "unmappedItems",
      "1 items not understood, first: SEA SAFETY MESSAGE 038/26 is listed twice with two texts",
      20
    ]
  ];

  test.each(cases)("%s", async (_name, body, kind, detail, count) => {
    const read = await readFrom(body);
    const failure = read.outcome === "incomplete" ? read.failure : undefined;
    expect([read.outcome, failure?.kind, read.warnings.length]).toEqual([
      "incomplete",
      kind,
      count
    ]);
    expect(failure?.detail).toContain(`the AMSA MSI page: ${detail}`);
  });

  test("HTTP errors, network errors and a stopped plugin", async () => {
    const reads = [
      await readFrom(async () => new Response("unavailable", { status: 503 })),
      await readFrom(async () => {
        throw new TypeError("fetch failed");
      })
    ];
    const stop = new AbortController();
    stop.abort();
    reads.push(await amsa.read(context(answering(PAGE), READ_AT, stop.signal)));
    expect(
      reads.map((r) => [
        r.outcome,
        r.outcome === "incomplete" ? r.failure.kind : "",
        r.outcome === "incomplete" ? r.failure.detail : "",
        r.warnings.length
      ])
    ).toEqual([
      ["incomplete", "httpStatus", "HTTP 503 from the AMSA MSI page", 0],
      ["incomplete", "network", "the AMSA MSI page: fetch failed", 0],
      ["incomplete", "stopped", "the read of the AMSA MSI page was stopped", 0]
    ]);
  });

  test("an empty Part 1 is no safety message: the rest of the page holds its structure", async () => {
    const read = await readFrom(edit(PAGE, ghostNet, ""));
    expect([read.outcome, read.warnings.length]).toEqual(["complete", 19]);
  });
});

describe("AMSA text grammar", () => {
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
  const pad = (n: number, width = 2): string => String(n).padStart(width, "0");

  test("an FM line's date-time group reads back to its instant, and a date not in the calendar to none", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2000, max: 2099 }),
        fc.integer({ min: 0, max: 11 }),
        fc.integer({ min: 1, max: 31 }),
        fc.integer({ min: 0, max: 23 }),
        fc.integer({ min: 0, max: 59 }),
        fc.constantFrom("JRCC", "RCC"),
        (year, month, day, hour, minute, from) => {
          const line = `FM ${from} AUSTRALIA ${pad(day)}${pad(hour)}${pad(minute)}Z ${MONTHS[month] ?? ""} ${pad(year % 100)}`;
          const ms = Date.UTC(year, month, day, hour, minute);
          const inCalendar = new Date(ms).getUTCDate() === day;
          expect(readIssueTime(line)).toBe(inCalendar ? ms : undefined);
        }
      ),
      { numRuns: 400 }
    );
  });

  test("a cancellation names each number of its series, never the message itself", () => {
    const series = fc.constantFrom(
      ["NAVAREA X", "NAVAREAX"],
      ["AUSCOAST WARNING", "AUSCOASTWARNING"],
      ["AUSCOAST WARNINGS", "AUSCOASTWARNING"],
      ["AUSCOAST", "AUSCOASTWARNING"],
      ["Navarea X", "NAVAREAX"],
      ["SEA SAFETY MESSAGE", "SEASAFETYMESSAGE"]
    );
    const own = warningKey({ authority: "NAVAREA X", number: 140, year: 2026 });
    if (own === undefined) {
      throw new Error("bad key");
    }
    fc.assert(
      fc.property(
        series,
        fc.array(fc.tuple(fc.integer({ min: 1, max: 9999 }), fc.boolean()), {
          minLength: 1,
          maxLength: 5
        }),
        fc.constantFrom(", ", ",", " AND ", " & "),
        ([written, authority], numbers, gap) => {
          const list = numbers.map(([n, long]) => `${pad(n, 3)}/${long ? "2026" : "26"}`).join(gap);
          const text = `SECURITE\nFM JRCC AUSTRALIA 120000Z DEC 26\nNAVAREA X 140/26\n2. CANCEL ${written} ${list}.\nNNNN`;
          const expected = [
            ...new Set(numbers.map(([n]) => `${authority}-${n}-2026`).filter((k) => k !== own))
          ];
          expect(readAmsaCancellations(text, own)).toEqual(expected);
        }
      ),
      { numRuns: 400 }
    );
  });

  test("positions south and east in the page's notations read to their place", () => {
    const notation = fc.constantFrom(
      (d: number, m: string, D: number, M: string) => `${pad(d)}-${m}S ${pad(D, 3)}-${M}E`,
      (d: number, m: string, D: number, M: string) => `${pad(d)}-${m} S ${pad(D, 3)}-${M} E`,
      (d: number, m: string, D: number, M: string) => `${pad(d)}-${m}\` S ${pad(D, 3)}-${M}\` E`,
      (d: number, m: string, D: number, M: string) => `${pad(d)} ${m}S ${pad(D, 3)} ${M}E`
    );
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 60 }),
        fc.integer({ min: 0, max: 5999 }),
        fc.integer({ min: 100, max: 174 }),
        fc.integer({ min: 0, max: 5999 }),
        notation,
        (latDeg, latCenti, lonDeg, lonCenti, write) => {
          const minutes = (c: number): string => `${pad(Math.floor(c / 100))}.${pad(c % 100)}`;
          const position = write(latDeg, minutes(latCenti), lonDeg, minutes(lonCenti));
          const message: PageMessage = {
            text: `SECURITE\nFM JRCC AUSTRALIA 111820Z DEC 26\nSEA SAFETY MESSAGE 038/26\nGHOST NET SIGHTED IN POSITION ${position}.\nNNNN`,
            area: "Safety Messages",
            listedAs: { authority: "SEA SAFETY MESSAGE", kind: "other" }
          };
          const mapped = mapMessage(message, READ_AT);
          const shape = typeof mapped === "string" ? undefined : mapped.geometry[0]?.shape;
          const at = shape?.type === "Point" ? shape.coordinates : [NaN, NaN];
          const want: Position = [
            lonDeg + (lonCenti / 100) * MINUTE,
            -(latDeg + (latCenti / 100) * MINUTE)
          ];
          expect(
            Math.abs((at[0] ?? NaN) - want[0]) < 1e-9 && Math.abs((at[1] ?? NaN) - want[1]) < 1e-9
          ).toBe(true);
        }
      ),
      { numRuns: 400 }
    );
  });
});

/**
 * The page is untrusted and read on the server's event loop: four times the page takes about
 * four times as long, never sixteen. Both inputs fit well under the 5 MiB fetch limit.
 */
describe("AMSA pages are read in time linear in their size", () => {
  const FILTERED = "the page is filtered: 'Select All Valid Australian MSI' is not checked";

  test("the filter is read as the pattern read it, for any run of inputs", () => {
    const piece = fc.constantFrom(
      '<input checked="checked"',
      ' id="SelectAll"',
      'xid="SelectAll"',
      'id="SelectAll"',
      ">",
      " ",
      "a"
    );
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 12 }), (pieces) => {
        const html = pieces.join("");
        const filtered = !/<input checked="checked"[^>]*\bid="SelectAll"/.test(html);
        return readPage(html).problems.includes(FILTERED) === filtered;
      }),
      { numRuns: 3000 }
    );
  });

  test("area headings read as the pattern read them, for any spacing", () => {
    const old = /<p>AUSCOAST coastal warning - area ([A-Z]):[ \t]*(nil)?[ \t]*<\/p>/gi;
    const page = (pieces: string[]): string =>
      pieces.map((p) => `<p>AUSCOAST coastal warning - area ${p}</p>`).join("");
    const piece = fc
      .tuple(
        fc.constantFrom("A", "b", "Z"),
        fc.constantFrom("", " ", "\t", "  \t "),
        fc.constantFrom("", "nil", "NIL", "nill", "x"),
        fc.constantFrom("", " ", "\t ", "   ")
      )
      .map(([letter, before, word, after]) => `${letter}:${before}${word}${after}`);
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 8 }), (pieces) => {
        const html = page(pieces);
        const want = [...html.matchAll(old)].map((m) => `${m[1]}${m[2] ?? "-"}`).join(",");
        const got = [...html.matchAll(AREA_HEADING)].map((m) => `${m[1]}${m[2] ?? "-"}`).join(",");
        return got === want;
      }),
      { numRuns: 3000 }
    );
  });

  test("an area heading of many spaces that does not close is read once", async () => {
    // Before the fix the two runs of spaces round an absent `nil` parted the spaces every way.
    const part3 = PAGE.indexOf("<p>Part 3. Coastal warnings:</p>");
    const pages = new Map(
      [4_000, 16_000].map((n) => [
        n,
        `${PAGE.slice(0, part3)}<p>Part 3. Coastal warnings:</p><p>AUSCOAST coastal warning - area A:${" ".repeat(n)}<hr />`
      ])
    );
    expect(readPage(pages.get(4_000) ?? "").problems).toContain(
      'Part 3 lists the AUSCOAST areas "", not ABCDEFGH'
    );
    const g = await growth(async (n) => readPage(pages.get(n) ?? ""), 4_000, 16_000);
    expect(g).toBeLessThan(8);
  });

  test("checked inputs that never close end the search once", async () => {
    // Before the fix each one searched the rest of the page for its id.
    const pages = new Map([5_000, 20_000].map((n) => [n, '<input checked="checked" '.repeat(n)]));
    expect(readPage(pages.get(5_000) ?? "").problems).toContain(FILTERED);
    const g = await growth(async (n) => readPage(pages.get(n) ?? ""), 5_000, 20_000);
    expect(g).toBeLessThan(8);
  });

  test("a run of tags that never close in a part is quoted once", async () => {
    // Before the fix the quote of what is not a message searched for a `>` from each `<`.
    const part1End = PAGE.indexOf("<hr", PAGE.indexOf("<p>Part 1. Safety Messages:</p>"));
    const pages = new Map(
      [5_000, 20_000].map((n) => [
        n,
        `${PAGE.slice(0, part1End)}${"<".repeat(n)}${PAGE.slice(part1End)}`
      ])
    );
    expect(readPage(pages.get(5_000) ?? "").problems[0]).toMatch(
      /^"<{60}\.\.\." in Safety Messages is not a message$/
    );
    const g = await growth(async (n) => readPage(pages.get(n) ?? ""), 5_000, 20_000);
    expect(g).toBeLessThan(8);
  });
});
